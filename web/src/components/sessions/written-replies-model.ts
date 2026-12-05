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
 * The read a chat's rows need: `tail` rows from the end reach the first row within the read's
 * reach (WRITTEN_ROWS_MAX rows from the end) not read as it now stands, with a few before it;
 * `marks` is every row of the chat as it stands, which the read's answer settles (a person's
 * message too: the lines no chat draws stand beside the row after them, whoever wrote it); `key` names
 * the read (the same rows in a new array ask nothing new). A reply above the reach is never read:
 * it falls back to its hidden lines after its words, and when only such replies are unread `tail`
 * is 0 (settle, no request). Null when every reply is read. `tailStamp` rides the last row's mark:
 * the lines that follow the last row (a turn's duration, its hook summary) are written with no
 * row changing, so the chat moves the stamp when a turn ends and the last rows are read again. Pure.
 */
export function rowsToRead(rows: readonly WrittenRow[], read: ReadonlyMap<string, string>, tailStamp = ''): { tail: number; marks: Map<string, string>; key: string } | null {
  const reach = Math.max(0, rows.length - WRITTEN_ROWS_MAX);
  const marks = new Map<string, string>();
  // The first row of each id: where a read for it starts.
  const firstAt = new Map<string, number>();
  let lastWithId = rows.length - 1;
  while (lastWithId >= 0 && !rows[lastWithId]!.msgId) lastWithId--;
  rows.forEach((m, i) => {
    if (!m.msgId) return;
    const mark = i === lastWithId && tailStamp ? `${rowMark(m)}:${tailStamp}` : rowMark(m);
    // Two rows may share an id (one message at the seam of an older page): they are one mark,
    // or the row whose mark lost would read as unread for ever, a read every quarter second.
    const before = marks.get(m.msgId);
    marks.set(m.msgId, before === undefined ? mark : `${before}|${mark}`);
    if (before === undefined) firstAt.set(m.msgId, i);
  });
  let first = -1;
  let unread = false;
  for (const [id, mark] of marks) {
    if (read.get(id) === mark) continue;
    unread = true;
    const at = firstAt.get(id)!;
    if (at >= reach && (first < 0 || at < first)) first = at;
  }
  if (!unread) return null;
  const tail = first < 0 ? 0 : Math.min(rows.length - first + WRITTEN_OVERLAP, rows.length, WRITTEN_ROWS_MAX);
  return { tail, marks, key: `${tail}|${[...marks].map(([id, mark]) => `${id}=${mark}`).join(',')}` };
}
