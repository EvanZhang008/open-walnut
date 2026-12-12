/**
 * Which rows of a chat its raw read is for (written-replies.tsx: experiments chat_hidden_parts and
 * threads_chat_cards), and which rows an answer settles. Pure, so the rule has its own test
 * (tests/web/written-replies.test.ts).
 *
 * Every row the chat holds gets its written text, wherever it was loaded from (2026-12-11: replies
 * an older page brought drew no cards). Two reads give it, the same history read the chat's own
 * reads use with `raw=1`:
 *  - the tail read: the last `tail` rows. For a long transcript the server answers it from the
 *    end of the file only, so its answer may hold fewer rows than asked: the oldest row it held is
 *    the `floor`, and the rows above it are not the tail read's to read again;
 *  - the older-page read (`before`): the page of rows older than a row the chat holds, as "Load
 *    earlier turns" reads it. Rows above the floor, and above WRITTEN_ROWS_MAX from the end, are
 *    read this way, newest first, one page at a time.
 * An answer settles only the rows it covered: the rows it held, and the rows between its oldest
 * held row and its end that it did not hold (the same read would not hold them again: they are
 * given up and fall back to their hidden lines after their words). A page that held no row of the
 * chat gives up every row above it, since every later page would start at the same row. So each
 * read settles rows or moves the floor up, and the reads end.
 */

/** The rows the tail read asks for at most: rows above it are read by older pages. */
export const WRITTEN_ROWS_MAX = 600;
/** Rows read again with the ones that need it: a reply that took a later message's card lines is among the last. */
export const WRITTEN_OVERLAP = 12;

/** What a row needs to be read for: its id, its time (where an older page starts), and its words and hidden lines as they stand. */
export interface WrittenRow { role: string; msgId?: string; timestamp?: string; text?: string; hidden?: string }

/** One read: the tail read (`tail` > 0), an older page (`before`), or neither (the rows in `ids` no read can reach: settled at once). */
export interface WrittenRead {
  tail: number;
  /** The row the page ends at (its time and id), as the chat's own older-page read names it. */
  before?: { at: string; id?: string };
  /** The ids of the rows this read is for, oldest first: the ones its answer can settle. */
  ids: string[];
  /** Every row of the chat as it stands. */
  marks: Map<string, string>;
  /** Names the read: the same rows in a new array ask nothing new. */
  key: string;
}

/** A row as last read: a row whose words or hidden lines changed since is read again. */
const rowMark = (m: WrittenRow): string => `${(m.text ?? '').length}:${(m.hidden ?? '').length}`;

/**
 * The read a chat's rows need, or null when every row is read as it stands. The tail read reaches
 * the first unread row at or below the tail's reach (the floor, and WRITTEN_ROWS_MAX rows from the
 * end), with a few before it; with no unread row there, an older page for the newest unread row
 * above it. `marks` is every row of the chat as it stands (a person's message too: the lines no
 * chat draws stand beside the row after them, whoever wrote it). `tailStamp` rides the last row's
 * mark: the lines that follow the last row (a turn's duration, its hook summary) are written with no
 * row changing, so the chat moves the stamp when a turn ends and the last rows are read again.
 * `floor`: the id of the oldest row the last cut tail answer held. Pure.
 */
export function rowsToRead(rows: readonly WrittenRow[], read: ReadonlyMap<string, string>, tailStamp = '', floor?: string): WrittenRead | null {
  const marks = new Map<string, string>();
  // The first and last row of each id: where a read for it starts, and the row after it.
  const firstAt = new Map<string, number>();
  const lastAt = new Map<string, number>();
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
    lastAt.set(m.msgId, i);
  });
  const reach = Math.max(0, rows.length - WRITTEN_ROWS_MAX, (floor && firstAt.get(floor)) || 0);
  // The first unread row in the tail's reach, and the newest unread one above it.
  let first = -1;
  let above: string | undefined;
  for (const [id, mark] of marks) {
    if (read.get(id) === mark) continue;
    const at = firstAt.get(id)!;
    if (at >= reach) { if (first < 0 || at < first) first = at; } else if (above === undefined || at > firstAt.get(above)!) above = id;
  }
  if (first >= 0) {
    const tail = Math.min(rows.length - first + WRITTEN_OVERLAP, rows.length, WRITTEN_ROWS_MAX);
    return plan(rows, marks, rows.length - tail, rows.length, { tail });
  }
  if (above === undefined) return null;
  // The page ends at the row after the newest unread one: the oldest row a read already covered.
  let end = lastAt.get(above)! + 1;
  while (end < rows.length && !rows[end]!.timestamp) end++;
  const head = rows[end];
  // No row after it to page from: no read reaches it, it falls back (settled with no request).
  if (!head?.timestamp) return plan(rows, marks, firstAt.get(above)!, lastAt.get(above)! + 1, { tail: 0 });
  return plan(rows, marks, 0, end, { tail: 0, before: { at: head.timestamp, ...(head.msgId ? { id: head.msgId } : {}) } });
}

function plan(rows: readonly WrittenRow[], marks: Map<string, string>, from: number, to: number, read: Pick<WrittenRead, 'tail' | 'before'>): WrittenRead {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (let i = from; i < to; i++) {
    const id = rows[i]!.msgId;
    if (id && !seen.has(id)) { seen.add(id); ids.push(id); }
  }
  const what = read.before ? `before:${read.before.at}:${read.before.id ?? ''}` : String(read.tail);
  return { ...read, ids, marks, key: `${what}|${[...marks].map(([id, mark]) => `${id}=${mark}`).join(',')}` };
}

/**
 * The rows an answer settles (their marks go read), and the new floor when a tail answer did not
 * reach as far as the chat. `held`: the ids the answer's rows carry; `reachedStart`: an older page
 * that reached the start of the transcript (it covers every row above it); `windowed`: a tail answer
 * the server read from the end of the file only (a long transcript), so the rows above its oldest
 * row are for older pages even when it held every row it was asked for. Pure.
 */
export function settledBy(want: WrittenRead, held: ReadonlySet<string>, answer: { reachedStart?: boolean; windowed?: boolean } = {}): { ids: string[]; floor?: string } {
  const oldest = want.ids.findIndex((id) => held.has(id));
  // The answer held no row it was for: a tail answer falls back for all of them (as before 2026-12-11),
  // and every older page would start at the same row, so the rows above it are given up too.
  if (oldest < 0 || (want.tail === 0 && !want.before)) return { ids: want.ids };
  if (want.before) return { ids: answer.reachedStart ? want.ids : want.ids.slice(oldest) };
  return oldest > 0 || answer.windowed ? { ids: want.ids.slice(oldest), floor: want.ids[oldest] } : { ids: want.ids };
}

/** The read marks after an answer settled `ids`: the rows it settled as they stood when asked, the others as they were; rows the chat no longer holds are dropped. Pure. */
export function marksAfter(prev: ReadonlyMap<string, string>, want: WrittenRead, ids: readonly string[]): Map<string, string> {
  const next = new Map<string, string>();
  for (const [id, mark] of prev) if (want.marks.has(id)) next.set(id, mark);
  for (const id of ids) {
    const mark = want.marks.get(id);
    if (mark !== undefined) next.set(id, mark);
  }
  return next;
}
