/**
 * Which rows of a chat its raw read is for (written-replies.tsx: experiments chat_hidden_parts and
 * threads_chat_cards), and which rows an answer settles. Pure, so the rule has its own test
 * (tests/web/written-replies.test.ts).
 *
 * Every row the chat draws gets its written text, wherever it was loaded from (2026-12-11: replies
 * an older page brought drew no cards). Only the rows the chat draws are read: from its render
 * window's start, with a margin above it (2026-12-12: a chat restored with 2,000 held rows read
 * every one of them, page by page, on every open, on transcripts where one read takes seconds).
 * Two reads give it, the same history read the chat's own reads use with `raw=1`:
 *  - the tail read: the last `tail` rows. For a long transcript the server answers it from the
 *    end of the file only, so its answer may hold fewer rows than asked: the oldest row it held is
 *    the `floor`, and the rows above it are not the tail read's to read again. An answer that held
 *    every row it was asked for never moves the floor newer (a turn's end reads a dozen rows);
 *  - the older-page read (`before`): the page of rows older than a row the chat holds, as "Load
 *    earlier turns" reads it. Rows above the floor, and above WRITTEN_ROWS_MAX from the end, are
 *    read this way, newest first, one page at a time.
 * An answer settles only the rows it covered: the rows it held, and the rows between its oldest
 * held row and its end that it did not hold (the same read would not hold them again: they are
 * given up and fall back to their hidden lines after their words). A page that held anything
 * settles the row it was for. A page that held no row of the chat (a failed one too) gives up only
 * its own rows (`own`: the PAGE_TURNS turns above its edge); the rows above them stay for the next
 * page. So each read settles at least the row it was for or moves the floor, and the reads end:
 * at most one read per unread row of the window, in practice one per page.
 */

/** The rows the tail read asks for at most: rows above it are read by older pages. */
export const WRITTEN_ROWS_MAX = 600;
/** Rows read again with the ones that need it: a reply that took a later message's card lines is among the last. */
export const WRITTEN_OVERLAP = 12;
/** Rows above the render window read with it, so a short scroll up finds them read. */
export const WRITTEN_MARGIN_ROWS = 20;
/** The turns of one older page (fetchSessionHistoryBefore asks for this many). */
export const PAGE_TURNS = 20;

/** What a row needs to be read for: its id, its time (where an older page starts), and its words and hidden lines as they stand. */
export interface WrittenRow { role: string; msgId?: string; timestamp?: string; text?: string; hidden?: string }

/** One read: the tail read (`tail` > 0), an older page (`before`), or neither (the rows in `ids` no read can reach: settled at once). */
export interface WrittenRead {
  tail: number;
  /** The row the page ends at (its time and id), as the chat's own older-page read names it. */
  before?: { at: string; id?: string };
  /** The ids of the rows this read is for, oldest first: the ones its answer can settle. */
  ids: string[];
  /** A page: the row it is for (the newest unread row above), and its own rows, the ones it gives up when it fails or holds none of the chat. */
  target?: string;
  own?: string[];
  /** A tail read: the floor it was planned with, when it stands above the read's first row (an answer that held every row keeps it). */
  floor?: string;
  /** Every row of the chat as it stands. */
  marks: Map<string, string>;
  /** Names the read: the same rows in a new array ask nothing new. */
  key: string;
}

/** A row as last read: a row whose words or hidden lines changed since is read again. */
const rowMark = (m: WrittenRow): string => `${(m.text ?? '').length}:${(m.hidden ?? '').length}`;

/**
 * Every row with an id as it stands. Two rows may share an id (one message at the seam of an older
 * page): they are one mark, or the row whose mark lost would read as unread for ever, a read every
 * quarter second. `tailStamp` rides the last one's (rowsToRead). Pure.
 */
export function marksOf(rows: readonly WrittenRow[], tailStamp = ''): Map<string, string> {
  const marks = new Map<string, string>();
  const last = lastWithId(rows);
  rows.forEach((m, i) => {
    if (!m.msgId) return;
    const mark = i === last && tailStamp ? `${rowMark(m)}:${tailStamp}` : rowMark(m);
    const before = marks.get(m.msgId);
    marks.set(m.msgId, before === undefined ? mark : `${before}|${mark}`);
  });
  return marks;
}
function lastWithId(rows: readonly WrittenRow[]): number {
  let i = rows.length - 1;
  while (i >= 0 && !rows[i]!.msgId) i--;
  return i;
}
/** A mark less the stamp the last row's carries. */
const plainMark = (mark: string): string => mark.split('|').map((one) => one.split(':').slice(0, 2).join(':')).join('|');

/**
 * The rows of a chat (`marks`) an answer of its own open holds as they stand (`answer`: that answer's
 * marks): read by it, with no read of their own. A row whose words or hidden lines differ is not.
 * `last` is left out: the chat's last row, when a turn ended since the answer was asked. Pure.
 */
export function heldByAnswer(marks: ReadonlyMap<string, string>, answer: ReadonlyMap<string, string>, last?: string): string[] {
  return [...marks].filter(([id, mark]) => id !== last && answer.get(id) === plainMark(mark)).map(([id]) => id);
}

/** A row cut in two keeps its own id on its first part only (tagged-reply-split.ts `~n`, `~an`): the row the chat holds. */
const baseId = (id: string): string => id.replace(/~a?\d+$/, '');

/** The id of the first row the window draws from `start` on (a part of a cut row names its row), or null when none has one. Pure. */
export function windowFromId(rows: readonly { msgId?: string }[], start: number): string | null {
  for (let i = Math.max(0, start); i < rows.length; i++) {
    const id = rows[i]!.msgId;
    if (id) return baseId(id);
  }
  return null;
}

/** Where the read starts in `rows`: the window's first row less the margin; 0 when the row is not held (read them all, as before 2026-12-12). Pure. */
export function readFrom(rows: readonly WrittenRow[], fromId: string | null): number {
  if (!fromId) return 0;
  const at = rows.findIndex((m) => m.msgId === fromId);
  return at < 0 ? 0 : Math.max(0, at - WRITTEN_MARGIN_ROWS);
}

/**
 * The rows read before (`marks`, as an earlier chat of the session left them) whose words or
 * hidden lines are not what they were then: what was read of them is not theirs any more. A row
 * no longer held is not among them. Pure.
 */
export function changedSince(rows: readonly WrittenRow[], marks: ReadonlyMap<string, string>): Set<string> {
  const now = marksOf(rows);
  const out = new Set<string>();
  for (const [id, mark] of marks) {
    const current = now.get(id);
    if (current !== undefined && current !== plainMark(mark)) out.add(id);
  }
  return out;
}

/**
 * The read a chat's rows need, or null when every row is read as it stands. The tail read reaches
 * the first unread row at or below the tail's reach (the floor, and WRITTEN_ROWS_MAX rows from the
 * end), with a few before it; with no unread row there, an older page for the newest unread row
 * above it. Only rows from `from` on are read (readFrom: the window the chat draws); `marks` is
 * still every row of the chat as it stands, so a row that left the window keeps what was read
 * (a person's message too: the lines no chat draws stand beside the row after them, whoever wrote
 * it). `tailStamp` rides the last row's mark: the lines that follow the last row (a turn's
 * duration, its hook summary) are written with no row changing, so the chat moves the stamp when a
 * turn ends and the last rows are read again. `floor`: the id of the oldest row the last cut tail
 * answer held. Pure.
 */
export function rowsToRead(rows: readonly WrittenRow[], read: ReadonlyMap<string, string>, tailStamp = '', floor?: string, from = 0): WrittenRead | null {
  const marks = marksOf(rows, tailStamp);
  // The first and last row of each id: where a read for it starts, and the row after it.
  const firstAt = new Map<string, number>();
  const lastAt = new Map<string, number>();
  rows.forEach((m, i) => {
    if (!m.msgId) return;
    if (!firstAt.has(m.msgId)) firstAt.set(m.msgId, i);
    lastAt.set(m.msgId, i);
  });
  const floorAt = floor === undefined ? undefined : firstAt.get(floor);
  const reach = Math.max(0, rows.length - WRITTEN_ROWS_MAX, floorAt || 0);
  // The first unread row in the tail's reach, and the newest unread one above it, in the window.
  let first = -1;
  let above: string | undefined;
  for (const [id, mark] of marks) {
    if (read.get(id) === mark) continue;
    const at = firstAt.get(id)!;
    if (lastAt.get(id)! < from) continue;
    if (at >= reach) { if (first < 0 || at < first) first = at; } else if (above === undefined || at > firstAt.get(above)!) above = id;
  }
  if (first >= 0) {
    const tail = Math.min(rows.length - first + WRITTEN_OVERLAP, rows.length, WRITTEN_ROWS_MAX);
    const kept = floorAt !== undefined && floorAt < rows.length - tail ? { floor } : {};
    return { ...plan(rows, marks, rows.length - tail, rows.length, { tail }), ...kept };
  }
  if (above === undefined) return null;
  // The page ends at the first row after the newest unread one that has a time and an id (where
  // the chat's own page read ends too: by id, not by a stamp an older row may share); a time alone
  // when no later row has both.
  const after = lastAt.get(above)! + 1;
  let end = after;
  while (end < rows.length && !(rows[end]!.timestamp && rows[end]!.msgId)) end++;
  if (end >= rows.length) { end = after; while (end < rows.length && !rows[end]!.timestamp) end++; }
  const head = rows[end];
  // No row after it to page from: no read reaches it, it falls back (settled with no request).
  if (!head?.timestamp) return plan(rows, marks, firstAt.get(above)!, after, { tail: 0 });
  // Its own rows: the PAGE_TURNS turns above its edge, and the row it is for whatever they hold.
  let start = end;
  for (let turns = 0; start > 0 && turns < PAGE_TURNS;) if (rows[--start]!.role === 'user') turns++;
  const own = plan(rows, marks, Math.min(start, firstAt.get(above)!), end, { tail: 0 }).ids;
  return { ...plan(rows, marks, 0, end, { tail: 0, before: { at: head.timestamp, ...(head.msgId ? { id: head.msgId } : {}) } }), target: above, own };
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
 * row are for older pages even when it held every row it was asked for; such an answer sets the
 * floor only where none stands above it. Pure.
 */
export function settledBy(want: WrittenRead, held: ReadonlySet<string>, answer: { reachedStart?: boolean; windowed?: boolean } = {}): { ids: string[]; floor?: string } {
  if (want.tail === 0 && !want.before) return { ids: want.ids };
  const oldest = want.ids.findIndex((id) => held.has(id));
  if (want.before) {
    if (answer.reachedStart) return { ids: want.ids };
    // Held none of the chat: its own rows are given up, the rows above stay for the next page.
    if (oldest < 0) return { ids: want.own ?? want.ids };
    // Held anything: the row it was for is settled too, or the same page would be asked again.
    const target = want.target === undefined ? -1 : want.ids.indexOf(want.target);
    return { ids: want.ids.slice(target < 0 ? oldest : Math.min(oldest, target)) };
  }
  // A tail answer that held no row it was for: they fall back (as before 2026-12-11).
  if (oldest < 0) return { ids: want.ids };
  if (oldest > 0) return { ids: want.ids.slice(oldest), floor: want.ids[oldest] };
  return answer.windowed ? { ids: want.ids, floor: want.floor ?? want.ids[0] } : { ids: want.ids };
}

/** How many times one page read moves down past a page that held only rows the chat does not hold (a gap), before it gives up its own rows. */
export const PAGE_HOPS = 3;

/**
 * The next page to ask when a page answer held no row of the chat but returned rows (it fell in a
 * gap between rows the chat holds, history-gap.ts): the page before its oldest row, by its time
 * and id. Undefined when the answer held a row of the chat, reached the start, or returned nothing
 * older to page from. The caller hops at most PAGE_HOPS times. Pure.
 */
export function pageHop(want: WrittenRead, answer: { messages: readonly { msgId?: string; timestamp?: string }[]; reachedStart?: boolean }): { at: string; id?: string } | undefined {
  if (!want.before || answer.reachedStart || answer.messages.length === 0) return undefined;
  const ids = new Set(want.ids);
  if (answer.messages.some((m) => m.msgId && ids.has(m.msgId))) return undefined;
  const edge = answer.messages.find((m) => m.timestamp && m.msgId) ?? answer.messages.find((m) => m.timestamp);
  if (!edge?.timestamp || (edge.timestamp === want.before.at && edge.msgId === want.before.id)) return undefined;
  return { at: edge.timestamp, ...(edge.msgId ? { id: edge.msgId } : {}) };
}

/** The read marks after an answer settled `ids`: the rows it settled as they stood when asked, the others as they were; rows the chat no longer holds (`held`: its rows now, else those it had when asked) are dropped. Pure. */
export function marksAfter(prev: ReadonlyMap<string, string>, want: Pick<WrittenRead, 'marks'>, ids: readonly string[], held: { has(id: string): boolean } = want.marks): Map<string, string> {
  const next = new Map<string, string>();
  for (const [id, mark] of prev) if (held.has(id)) next.set(id, mark);
  for (const id of ids) {
    const mark = want.marks.get(id);
    if (mark !== undefined) next.set(id, mark);
  }
  return next;
}
