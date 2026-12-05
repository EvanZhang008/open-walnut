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
 * The read a chat's rows need: `tail` rows from the end reach the first reply within the read's
 * reach (WRITTEN_ROWS_MAX rows from the end) not read as it now stands, with a few before it;
 * `marks` is every reply of the chat as it stands, which the read's answer settles; `key` names
 * the read (the same rows in a new array ask nothing new). A reply above the reach is never read:
 * it falls back to its hidden lines after its words, and when only such replies are unread `tail`
 * is 0 (settle, no request). Null when every reply is read. Pure.
 */
export function rowsToRead(rows: readonly WrittenRow[], read: ReadonlyMap<string, string>): { tail: number; marks: Map<string, string>; key: string } | null {
  const reach = Math.max(0, rows.length - WRITTEN_ROWS_MAX);
  let first = -1;
  let unread = false;
  const marks = new Map<string, string>();
  rows.forEach((m, i) => {
    if (m.role !== 'assistant' || !m.msgId) return;
    const mark = rowMark(m);
    marks.set(m.msgId, mark);
    if (read.get(m.msgId) === mark) return;
    unread = true;
    if (first < 0 && i >= reach) first = i;
  });
  if (!unread) return null;
  const tail = first < 0 ? 0 : Math.min(rows.length - first + WRITTEN_OVERLAP, rows.length, WRITTEN_ROWS_MAX);
  return { tail, marks, key: `${tail}|${[...marks].map(([id, mark]) => `${id}=${mark}`).join(',')}` };
}
