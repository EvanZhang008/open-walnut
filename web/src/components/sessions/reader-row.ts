/**
 * The reader's place in a session chat box, read off the rows drawn (SessionChatHistory): the row
 * at the top of the box, which every change of the render window above the reader keeps where it
 * is (`placeIn`), and which row the window keeps on screen when it drops rows (`readerRowIndex`,
 * render-window.ts `bound`).
 */

/** A row of the chat's history, as these read it. */
type Row = { msgId?: string; walnutMessageId?: string };

/** The reader's place in a chat box: the first message rows that start on screen, by id (a pass
 *  can draw a row again as a new element, and a row that starts above the box can take in rows
 *  drawn above it: a folded turn whose first rows were not drawn yet), the row at its top, and the
 *  distance from the bottom for when none of them is left. */
export interface ReaderPlace {
  row: Element | null;
  top: number;
  marks: Array<{ id: string; top: number }>;
  dist: number;
}
/** How many message rows on screen a place remembers by id. */
const PLACE_MARKS = 4;

export function placeIn(el: HTMLElement): ReaderPlace {
  const box = el.getBoundingClientRect();
  const row = rowAtTop(el);
  const marks: ReaderPlace['marks'] = [];
  const ided = el.querySelectorAll<HTMLElement>('[data-message-id]');
  for (let i = firstWith(ided, (r) => r.top >= box.top - 1); i < ided.length && marks.length < PLACE_MARKS; i++) {
    const rect = ided[i]!.getBoundingClientRect();
    if (rect.top >= box.bottom) break;
    if (rect.height > 0 && rect.top >= box.top - 1) marks.push({ id: ided[i]!.getAttribute('data-message-id')!, top: rect.top - box.top });
  }
  return { row, top: row ? row.getBoundingClientRect().top - box.top : 0, marks, dist: el.scrollHeight - el.scrollTop };
}

/**
 * Put the box back at `place`: the first remembered message row still drawn where it was, else
 * the row at the top. False when none is left (the caller falls back to the distance from the
 * bottom).
 */
export function putPlaceBack(el: HTMLElement, place: ReaderPlace): boolean {
  const boxTop = el.getBoundingClientRect().top;
  for (const m of place.marks) {
    const r = el.querySelector(`[data-message-id="${CSS.escape(m.id)}"]`);
    if (!r) continue;
    el.scrollTop += r.getBoundingClientRect().top - boxTop - m.top;
    return true;
  }
  if (place.row?.isConnected) {
    el.scrollTop += place.row.getBoundingClientRect().top - boxTop - place.top;
    return true;
  }
  return false;
}
/** The rows a place is kept by: a message, a run, a folded turn. */
const PLACE_ROWS = '[data-msg-index], [data-turn-fold-index]';
/**
 * The innermost row whose bottom is below the box's top edge: the row the reader reads at the top.
 * A search over the rows in document order, never a hit test at a point: the point can be on
 * "Load earlier turns" above the first row, or under a menu laid over the chat, and then no row
 * is found. Rows hold rows (a folded turn holds its messages): the search goes on inside the row
 * it found, so a row that holds many is never the one kept.
 */
export function rowAtTop(el: HTMLElement): HTMLElement | null {
  const top = el.getBoundingClientRect().top + 1;
  const below = (r: DOMRect) => r.bottom > top;
  const rows = el.querySelectorAll<HTMLElement>(PLACE_ROWS);
  let row: HTMLElement | null = rows[firstWith(rows, below)] ?? null;
  while (row) {
    const inner: NodeListOf<HTMLElement> = row.querySelectorAll<HTMLElement>(PLACE_ROWS);
    const next: HTMLElement | undefined = inner[firstWith(inner, below)];
    if (!next) break;
    row = next;
  }
  return row;
}
/** The index of the first of `rows` (document order) whose box passes `test` (false, then true). */
function firstWith(rows: NodeListOf<HTMLElement>, test: (r: DOMRect) => boolean): number {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (test(rows[mid]!.getBoundingClientRect())) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}
/** The id a row is known by in the rows it was drawn from. */
export const rowIdOf = (m: Row | undefined): string | undefined => m?.msgId ?? m?.walnutMessageId;
export function indexOfRowId(rows: ReadonlyArray<Row>, id: string): number {
  for (let i = 0; i < rows.length; i++) if (rowIdOf(rows[i]) === id) return i;
  return -1;
}
/** The row a jump or a restore moved the window to: by id, or by index when the row has none. */
export interface RowFocus { id?: string; at: number }
/**
 * The row the window keeps on screen (render-window.ts `bound.focus`), as an index into `rows`:
 * the row a jump or a restore named (`focus`), else the reader's row at the box's top, else the
 * last row drawn when the reader is below every row (the live turn under the history). A row's
 * `data-msg-index` counts in the rows the DOM was drawn from (`drawnFrom`), which may not be these
 * any more (an older page prepends), so it is read back by the row's id. Null when nothing is
 * drawn: the window then cuts nothing.
 */
export function readerRowIndex(
  el: HTMLElement | null, rows: ReadonlyArray<Row>,
  focus: RowFocus | null, drawnFrom: ReadonlyArray<Row> | null,
): number | null {
  if (focus) {
    const at = focus.id ? indexOfRowId(rows, focus.id) : focus.at < rows.length ? focus.at : -1;
    if (at >= 0) return at;
  }
  if (!el) return null;
  let row = rowAtTop(el);
  if (!row) {
    const all = el.querySelectorAll<HTMLElement>(PLACE_ROWS);
    row = all[all.length - 1] ?? null;
  }
  if (!row) return null;
  const id = row.getAttribute('data-message-id');
  if (id) {
    const at = indexOfRowId(rows, id);
    if (at >= 0) return at;
  }
  const index = Number(row.getAttribute('data-msg-index') ?? row.getAttribute('data-turn-fold-index'));
  if (!Number.isInteger(index) || !drawnFrom) return null;
  // The live turn's fold with no history row in it (-1): after every row.
  if (index < 0) return rows.length > 0 ? rows.length - 1 : null;
  if (drawnFrom === rows) return index < rows.length ? index : null;
  const was = rowIdOf(drawnFrom[index]);
  const at = was ? indexOfRowId(rows, was) : -1;
  return at >= 0 ? at : null;
}
