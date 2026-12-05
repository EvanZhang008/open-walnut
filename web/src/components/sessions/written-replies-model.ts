/**
 * Which rows of a chat its raw read is for (written-replies.tsx, experiment chat_hidden_parts).
 * Pure, so the rule has its own test (tests/web/written-replies.test.ts).
 */

/** The rows one read covers at most: a longer chat keeps its newest. */
export const WRITTEN_ROWS_MAX = 600;
/** Rows read again with the ones that need it: a reply that took a later message's card lines is among the last. */
export const WRITTEN_OVERLAP = 12;

/** What a row needs to be read for: its id, and its words and hidden lines as they stand. */
export interface WrittenRow { role: string; msgId?: string; text?: string; hidden?: string }

/** A row as last read: a row whose words or hidden lines changed since is read again. */
const rowMark = (m: WrittenRow): string => `${(m.text ?? '').length}:${(m.hidden ?? '').length}`;

/**
 * The read a chat's rows need: `tail` rows from the end reach the first reply not read as it now
 * stands (with a few before it, at most WRITTEN_ROWS_MAX), and `marks` is every reply of the chat
 * as it stands, which the read's answer settles (a reply above the read's reach falls back to its
 * hidden lines after its words). Null when every reply is read. Pure.
 */
export function rowsToRead(rows: readonly WrittenRow[], read: ReadonlyMap<string, string>): { tail: number; marks: Map<string, string> } | null {
  let first = -1;
  const marks = new Map<string, string>();
  rows.forEach((m, i) => {
    if (m.role !== 'assistant' || !m.msgId) return;
    const mark = rowMark(m);
    marks.set(m.msgId, mark);
    if (first < 0 && read.get(m.msgId) !== mark) first = i;
  });
  if (first < 0) return null;
  return { tail: Math.min(rows.length - first + WRITTEN_OVERLAP, rows.length, WRITTEN_ROWS_MAX), marks };
}
