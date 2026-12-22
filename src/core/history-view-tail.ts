/**
 * What of a session's kept view (history-view-snapshot.ts) may move with no row of the
 * conversation changed, and how a small `.meta` carries it instead of the view file.
 *
 * Why (2026-12-22): every start of the live server asks each host which sessions' transcripts
 * moved since their view was kept, and fetches those views again: 803 in a day of 31 starts, 88 and
 * 78 of them written (96 and 90 MB) in the first ten minutes of two starts. By the server's log
 * about four in ten of those sessions were at rest, their last turn's view kept already. Claude
 * Code appends about 0.9 KB of its own bookkeeping to a transcript when its process ends
 * (`last-prompt`, `api-request-route`, `cost-state`; seen with a made-up session). That changes no
 * message, but it changed the view's text, and so wrote the whole file, in these places:
 *  - the last row's `asides` (the lines no chat draws, for the raw view) gain those lines;
 *  - a view is read from a window of the file's last bytes, so a longer file moves the window's
 *    start: rows leave at the top, and `total` counts the rows of the window;
 *  - `walnutMessageId` on the rows of a person's messages comes from this process's memory
 *    (echo-claims.ts), so after a restart a new answer of the same rows has none.
 * The first two go into the `.meta` and a reader puts them back, so it gets the view as it was
 * saved. The ids stay in the file: they say which send a row is, and that does not change.
 */
import type { SessionHistoryMessage } from './session-history.js';

/** The kept view over its file's rows: its newest `rows` rows, its `total`, its last row's `asides`. */
export interface HistoryViewTail {
  rows: number;
  total: number;
  asides?: SessionHistoryMessage['asides'];
}

/** A tail past this is no small write any more: the view is written whole. */
export const VIEW_TAIL_MAX_CHARS = 64 * 1024;
/** A file past this is not parsed to compare it (the parse holds the loop): it is written whole. */
export const VIEW_COMPARE_MAX_CHARS = 3 * 1024 * 1024;

/** What a view file holds beside its rows' text: compared or carried here, never as a row. */
const CARRIED = new Set(['messages', 'total', 'readyKey', 'origin', 'contentAt', 'savedAt']);

type Fields = Record<string, unknown>;

/** Every other field of a view (its schema, `windowed`, the fork, the first message), as text. */
const otherFields = (view: Fields): string =>
  JSON.stringify(Object.keys(view).filter((k) => !CARRIED.has(k) && view[k] !== undefined).sort().map((k) => [k, view[k]]));

/** `kept`, a row of the file, shows what `row` shows. An id only the file has is no difference, one only `row` has is. */
function sameRow(row: SessionHistoryMessage, kept: SessionHistoryMessage, last: boolean): boolean {
  const { walnutMessageId, asides, ...rest } = row;
  const { walnutMessageId: keptId, asides: keptAsides, ...keptRest } = kept;
  if (walnutMessageId !== undefined && walnutMessageId !== keptId) return false;
  if (!last && JSON.stringify(asides) !== JSON.stringify(keptAsides)) return false;
  return JSON.stringify(rest) === JSON.stringify(keptRest);
}

/**
 * The tail that makes the view file's text (`fileText`) the view `body`, or null when it takes
 * other rows: the file is then written.
 */
export function viewTailOver(fileText: string, body: Fields & { messages: SessionHistoryMessage[]; total: number }): HistoryViewTail | null {
  const rows = body.messages;
  const newest = rows[rows.length - 1];
  if (!newest || fileText.length > VIEW_COMPARE_MAX_CHARS) return null;
  // A new last row is a real change (a turn): said without parsing the file.
  if (newest.msgId && !fileText.includes(JSON.stringify(newest.msgId))) return null;
  let file: Fields;
  try { file = JSON.parse(fileText) as Fields; } catch { return null; }
  const kept = file.messages as SessionHistoryMessage[];
  if (!Array.isArray(kept) || kept.length < rows.length || otherFields(file) !== otherFields(body)) return null;
  // Rows leave at the top only of a window of the conversation, and an index into the rows allows none to.
  if (kept.length > rows.length && (body.windowed !== true || body.forkBoundaryIndex !== undefined)) return null;
  for (let i = 1; i <= rows.length; i++) {
    if (!sameRow(rows[rows.length - i]!, kept[kept.length - i]!, i === 1)) return null;
  }
  const tail: HistoryViewTail = { rows: rows.length, total: body.total, ...(newest.asides ? { asides: newest.asides } : {}) };
  return JSON.stringify(tail).length > VIEW_TAIL_MAX_CHARS ? null : tail;
}

/** The view a file's rows and its `.meta`'s tail make: what was saved. */
export function withViewTail<T extends { messages: SessionHistoryMessage[]; total: number }>(view: T, tail: HistoryViewTail): T {
  const messages = view.messages.slice(-tail.rows);
  const newest = messages[messages.length - 1];
  if (newest) {
    const { asides: _asides, ...rest } = newest;
    messages[messages.length - 1] = { ...rest, ...(tail.asides ? { asides: tail.asides } : {}) };
  }
  return { ...view, messages, total: tail.total };
}

/** A `.meta`'s tail as read from disk; undefined when it is none. */
export function parseViewTail(value: unknown): HistoryViewTail | undefined {
  const t = value as Partial<HistoryViewTail> | undefined;
  if (!t || typeof t !== 'object' || !Number.isInteger(t.rows) || t.rows! <= 0 || typeof t.total !== 'number') return undefined;
  return { rows: t.rows!, total: t.total, ...(Array.isArray(t.asides) ? { asides: t.asides } : {}) };
}
