/**
 * The page's half of `have` (src/web/routes/history-answer-tag.ts): a whole history answer comes with a
 * tag, and the next open names it, so an answer that would be the same comes back as `unchanged` with no rows.
 *
 * A tag may be named only for the rows that answer brought: named for any others, `unchanged` would
 * pass them off as current. So it is kept with the very array those rows are in. Every change of a
 * chat's rows (a delta, an event, an older page, a trim for storage) makes another array, and a cache
 * entry whose rows are not that array names nothing, whoever wrote it. IndexedDB keeps the two
 * references one: a copy of an entry is made as a whole. The rule for a writer: never edit a kept row
 * in place, make a new array with a new row; nothing here could tell.
 */
import type { SessionHistoryMessage } from '@/types/session';
import type { SessionHistoryResult } from '@/api/sessions';

export interface AnsweredRows { tag: string; rows: SessionHistoryMessage[] }

/** What to keep beside the rows held after `result` was folded in: nothing, when they are not its rows alone. */
export function answeredRows(result: SessionHistoryResult, held: SessionHistoryMessage[]): AnsweredRows | undefined {
  if (!result.tag || held.length !== result.messages.length || held.some((m, i) => m !== result.messages[i])) return undefined;
  return { tag: result.tag, rows: held };
}

/** The `have` of a read that answers for these kept rows: their answer's tag, or '' (only a tag is asked for). */
export function tagOfRows(kept: { messages: SessionHistoryMessage[]; answer?: AnsweredRows }): string {
  return kept.answer?.rows === kept.messages ? kept.answer.tag : '';
}

/** The answer to a read that named the tag of `kept`, with the rows `unchanged` left out. */
export function withKeptRows(result: SessionHistoryResult, kept: { messages: SessionHistoryMessage[] }): SessionHistoryResult {
  return result.unchanged ? { ...result, messages: kept.messages } : result;
}
