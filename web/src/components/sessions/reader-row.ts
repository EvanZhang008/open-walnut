/**
 * The reader's place in a session chat box, read off the rows drawn (SessionChatHistory): the row
 * at the top of the box, which every change of the render window above the reader keeps where it
 * is (`placeIn`), and which row the window keeps on screen when it drops rows (`readerRowIndex`,
 * render-window.ts `bound`).
 */

import { chatRoom } from '@/utils/chat-room';

/** A row of the chat's history, as these read it. */
type Row = { msgId?: string; walnutMessageId?: string; role?: string };

/** The reader's place in a chat box: the first message rows that start on screen, by the element
 *  measured and by id (a pass can draw a row again as a new element, and a row that starts above
 *  the box can take in rows drawn above it: a folded turn whose first rows were not drawn yet), the
 *  row at its top, the distance from the bottom for when none of them is left, where the box was
 *  scrolled when it was measured, and how far the reader scrolled it since (`moved`: the rows'
 *  tops are as measured, each `moved` higher now). */
export interface ReaderPlace {
  row: Element | null;
  top: number;
  marks: Array<{ id: string; top: number; el: Element }>;
  dist: number;
  scrollTop: number;
  moved: number;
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
    if (rect.height > 0 && rect.top >= box.top - 1) marks.push({ id: ided[i]!.getAttribute('data-message-id')!, top: rect.top - box.top, el: ided[i]! });
  }
  return { row, top: row ? row.getBoundingClientRect().top - box.top : 0, marks, dist: el.scrollHeight - el.scrollTop, scrollTop: el.scrollTop, moved: 0 };
}

/**
 * Today's place, with the experiment chat_render_window_bound off: the row under the box's top
 * edge by a hit test, and the distance from the bottom. No marks: it is put back by that row alone.
 */
export function placeUnderTop(el: HTMLElement): ReaderPlace {
  const box = el.getBoundingClientRect();
  let row: Element | null = null;
  for (const x of [box.left + box.width / 2, box.left + 24]) {
    const hit = document.elementFromPoint(x, box.top + 8);
    // The row itself, not a sticky header inside it (a code block's), which keeps its place.
    if (hit && el.contains(hit) && hit !== el) { row = hit.closest('[data-msg-index], [data-turn-fold-index]'); if (row) break; }
  }
  return { row, top: row ? row.getBoundingClientRect().top - box.top : 0, marks: [], dist: el.scrollHeight - el.scrollTop, scrollTop: el.scrollTop, moved: 0 };
}

/**
 * The place a window pass read in its render, as it stands in the commit: a box the reader scrolled
 * since (a render that yielded) moved by that much, as a held place's scrolls do; a box the commit
 * pinned at its end, where rows dropped below clamp it, keeps the place as read.
 */
export function passPlaceIn(el: HTMLElement, taken: ReaderPlace): ReaderPlace {
  const top = el.scrollTop;
  const pinned = top >= el.scrollHeight - el.clientHeight - 1;
  return pinned ? taken : { ...taken, moved: top - taken.scrollTop };
}

/**
 * How far the browser moved the box in a cut's commit, with no write: the rows the cut took off
 * above left the content shorter than the place it was taken at, and the box stands at its new end,
 * higher than that place (0: no such clamp; a reader who went to the end since went down to it).
 * No move of the reader: the caller tells the line anchor so, as of a hold (useLineAnchor `held`).
 */
export function cutClampOf(el: HTMLElement, taken: ReaderPlace): number {
  const top = el.scrollTop;
  return top < taken.scrollTop && top >= el.scrollHeight - el.clientHeight - 1 ? top - taken.scrollTop : 0;
}

/**
 * The place a chat's window restore puts back in this commit: the one it holds (a growth step,
 * "Load earlier turns", an older page) before the one its pass read, or none. The box is read only
 * for a pass's place: the restore runs on every growth step and window change of a chat, and a read
 * with nothing to put back laid the page out for nothing (2026-12-10, 131 ms of one Home to Org on
 * the user's data). `fromPass`: the pass's place is the one put back.
 */
export function placeToPut<H extends ReaderPlace>(el: HTMLElement | null, held: H | null, taken: ReaderPlace | null): { place: H | ReaderPlace; fromPass: boolean } | null {
  if (!el) return null;
  if (held) return { place: held, fromPass: false };
  return taken ? { place: passPlaceIn(el, taken), fromPass: true } : null;
}

/** The reader's place as the experiment has it: by rows (`placeIn`) when on, today's when off. */
export function takePlace(el: HTMLElement, bound: boolean): ReaderPlace {
  return bound ? placeIn(el) : placeUnderTop(el);
}

/**
 * The place after the reader scrolled the box: every row moved up by what the box scrolled since
 * the measure, so a place by rows moves with them, with no new measure; measured again once the box
 * is more than half a screen from where it was measured, where the rows it names leave the screen
 * (and a row above that grew since, an image loading, is read again). Today's place (experiment
 * off) is measured again on every scroll, as it was.
 */
export function placeAfterScroll(el: HTMLElement, p: ReaderPlace, bound: boolean): ReaderPlace {
  if (!bound) return placeUnderTop(el);
  const moved = el.scrollTop - p.scrollTop;
  if (Math.abs(moved) > el.clientHeight / 2) return placeIn(el);
  return { ...p, moved, dist: el.scrollHeight - el.scrollTop };
}

/**
 * A growth step's place taken while the box had nothing to scroll (every row drawn in view), by a
 * reader who left the end: they are at the top of the transcript, not at its end. Kept by its
 * distance from the bottom (a box with no scroll range measures its own height) or by a row (the
 * rows drawn first are the newest), the place lands the box at the end. Seen 2026-12-08: a wheel
 * up while a session opened, before its box could scroll, was taken back by the render window's
 * next step, and the first "Load earlier turns" press missed (first-open-wheel-before-rows.spec.ts).
 */
export function stepFromTopOfAll(place: ReaderPlace, clientHeight: number, following: boolean): boolean {
  return !following && place.scrollTop + place.moved <= 0 && place.dist <= clientHeight + 1;
}

/**
 * Put the box back at `place`: the first remembered message row still drawn where it was, else
 * the row at the top. False when none is left (the caller falls back to the distance from the
 * bottom).
 */
export function putPlaceBack(el: HTMLElement, place: ReaderPlace): boolean {
  const boxTop = el.getBoundingClientRect().top;
  for (const m of place.marks) {
    // The element measured while it is still drawn: a row's live stream block wears the id of its
    // saved twin, so the first element with the id may be the other one.
    const r = m.el.isConnected && el.contains(m.el) ? m.el : el.querySelector(`[data-message-id="${CSS.escape(m.id)}"]`);
    if (!r) continue;
    el.scrollTop += r.getBoundingClientRect().top - boxTop - (m.top - place.moved);
    return true;
  }
  if (place.row?.isConnected) {
    el.scrollTop += place.row.getBoundingClientRect().top - boxTop - (place.top - place.moved);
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
 * The element a jump's row is drawn in, or null when it is not drawn: its own element by id, else
 * the row it is drawn inside (a run of tool calls, the calls split off a row's words), the last
 * row at or before its index. Indexes count in the rows the DOM was drawn from (`domRows`), whose
 * rows up to `drawnEnd` are drawn.
 */
export function focusElement(
  el: HTMLElement, focus: RowFocus, domRows: ReadonlyArray<Row> | null, drawnEnd: number,
): HTMLElement | null {
  if (focus.id) {
    const own = el.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(focus.id)}"]`);
    if (own) return own;
  }
  const at = focus.id && domRows ? indexOfRowId(domRows, focus.id) : focus.at;
  if (at < 0 || at >= drawnEnd) return null;
  let best: HTMLElement | null = null;
  let bestAt = -1;
  for (const r of el.querySelectorAll<HTMLElement>('[data-msg-index]')) {
    const i = Number(r.getAttribute('data-msg-index'));
    if (Number.isInteger(i) && i <= at && i > bestAt) { best = r; bestAt = i; }
  }
  return best;
}
/** The index a row wears (a turn's fold: its first row's), in the rows the DOM was drawn from. */
const indexAttr = (r: Element): number => Number(r.getAttribute('data-msg-index') ?? r.getAttribute('data-turn-fold-index'));
/** Of `rows`, the one with the highest index up to `at`; of several with that index the last, the innermost. */
function lastRowAt(rows: Iterable<HTMLElement>, at: number): HTMLElement | null {
  let best: HTMLElement | null = null;
  for (const r of rows) {
    const i = indexAttr(r);
    if (Number.isInteger(i) && i >= 0 && i <= at && (!best || i >= indexAttr(best))) best = r;
  }
  return best;
}
const isFold = (r: Element) => r.hasAttribute('data-turn-fold-index');
const wearsId = (r: Element) => r.hasAttribute('data-message-id');

/**
 * The row a jump leaves from (useJumpBack.ts). Many rows wear an index and no message id: a run of
 * calls or of system lines, a turn's fold, the calls split off a message's words. Those calls wear the
 * index of the words above them, so `ownId` says whether the row itself wore the id: with none, the id
 * only says what the index is by now.
 */
export interface TopRow extends RowFocus { ownId: boolean; fold: boolean; top: number; height: number }

/**
 * The row at the top of the box, or the last named one above it. The running turn's rows have no name:
 * they wear no index, and its fold wears -1 or the index of the row before it, which is another row's by
 * the time the turn ends. So such a fold is never the name, whether the reader is in it or below it.
 */
export function topRowOf(el: HTMLElement, domRows: ReadonlyArray<Row> | null): TopRow | null {
  const drawn = [...el.querySelectorAll<HTMLElement>(PLACE_ROWS)].filter((r) => indexAttr(r) >= 0 && r.getBoundingClientRect().height > 0);
  const atTop = rowAtTop(el);
  const last = atTop && drawn.includes(atTop) ? drawn.indexOf(atTop) : drawn.length - 1;
  const row = drawn.filter((r, i) => i <= last && !(i > 0 && isFold(r) && indexAttr(r) === indexAttr(drawn[i - 1]!))).at(-1);
  if (!row) return null;
  const at = indexAttr(row);
  const id = row.getAttribute('data-message-id') ?? rowIdOf(domRows?.[at]);
  const r = row.getBoundingClientRect();
  return { ...(id ? { id } : {}), at, ownId: wearsId(row), fold: isFold(row), top: r.top - el.getBoundingClientRect().top, height: r.height };
}

/**
 * How far the box is off a row kept by `topRowOf` (px), or null when neither the row nor what holds it
 * is drawn. `own`: found itself, so no other row need be drawn for it.
 */
export function topRowDrift(el: HTMLElement, kept: TopRow, domRows: ReadonlyArray<Row> | null, drawnEnd: number): { by: number; own: boolean } | null {
  const at = kept.id && domRows ? indexOfRowId(domRows, kept.id) : kept.at;
  if (at < 0 || at >= drawnEnd) return null;
  const rows = [...el.querySelectorAll<HTMLElement>(PLACE_ROWS)];
  const found = (kept.ownId ? rows.find((r) => r.getAttribute('data-message-id') === kept.id) : undefined) ?? lastRowAt(rows, at);
  // A fold is looked up by what it holds: the last fold before its index can be an earlier turn's.
  const row = (kept.fold ? found?.closest<HTMLElement>('[data-turn-fold-index]') : null) ?? found;
  if (!row) return null;
  const boxTop = el.getBoundingClientRect().top;
  const now = row.getBoundingClientRect();
  const own = indexAttr(row) === at && wearsId(row) === kept.ownId && isFold(row) === kept.fold;
  const keptEnd = kept.top + kept.height;
  // Where a row that is not back in its old place goes: under the header, which lies over the box's top.
  const roomTop = chatRoom(el).top - boxTop;
  const to = (top: number, r = now) => ({ by: r.top - boxTop - top, own });

  // The row itself, with its end above the box: the reader was in the running turn's steps below it, so
  // the same distance finds them. Unless that is inside a message now: the turn ended and its steps were
  // shut, so the nearest steps above are the ones he was in.
  if (own && keptEnd <= 0) {
    const after = rows.slice(rows.indexOf(row) + 1);
    const down = kept.top - (now.top - boxTop);
    const under = after.findIndex((r) => {
      const b = r.getBoundingClientRect();
      return wearsId(r) && b.top - boxTop + down <= 0 && b.bottom - boxTop + down > 0;
    });
    // Not a later turn's steps: that begins at a person's message right after an answer.
    const next = after.findIndex((r, i) => i > 0 && wearsId(r) && wearsId(after[i - 1]!) && domRows?.[indexAttr(r)]?.role === 'user');
    const steps = under < 0 ? undefined : after.slice(0, next < 0 ? under : Math.min(under, next)).filter((r) => !wearsId(r)).at(-1);
    return steps ? to(roomTop, steps.getBoundingClientRect()) : to(kept.top);
  }
  if (own && now.height >= kept.height) return to(kept.top);
  // A run or a fold that took in older rows in front: what the reader saw is as far from its end.
  if (!own && !kept.ownId && !wearsId(row) && isFold(row) === kept.fold && now.height >= kept.height) return to(keptEnd - now.height);
  // Shorter than it was, or gone into another row: that row, in view.
  const top = own ? kept.top : Math.max(roomTop, kept.top);
  return to(top + now.height > roomTop ? top : roomTop);
}
/**
 * The row the window keeps on screen (render-window.ts `bound.focus`), as an index into `rows`:
 * the row a jump or a restore named (`focus`), else the reader's row at the box's top, else the
 * last row drawn when the reader is below every row (the live turn under the history). A row's
 * `data-msg-index` counts in the rows the DOM was drawn from (`domRows`), which may not be these
 * any more (an older page prepends), so it is read back by the row's id. Null when nothing is
 * drawn: the window then cuts nothing.
 */
export function readerRowIndex(
  el: HTMLElement | null, rows: ReadonlyArray<Row>,
  focus: RowFocus | null, domRows: ReadonlyArray<Row> | null,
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
  if (!Number.isInteger(index) || !domRows) return null;
  // The live turn's fold with no history row in it (-1): after every row.
  if (index < 0) return rows.length > 0 ? rows.length - 1 : null;
  if (domRows === rows) return index < rows.length ? index : null;
  const was = rowIdOf(domRows[index]);
  const at = was ? indexOfRowId(rows, was) : -1;
  return at >= 0 ? at : null;
}
