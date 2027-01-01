/**
 * The row a plain list is read at, for a page that moves itself (self-move.ts): Home's tasks and the Org
 * list keep a number of pixels (MainPage.tsx keepTodoScroll, org-place.ts), and after a load the same
 * number shows another row once a task came in or went out above. So the page that leaves writes down the
 * row too, in the note of its move, and the page that comes puts that row back where it stood.
 *
 * Read only at a move and at the first scroll of the page after it: nothing here runs while he scrolls.
 */
import { markProgrammaticScroll } from './programmatic-scroll';
import { SELF_MOVE_NOTE_KEY } from './self-move';

export interface RowPlace {
  id: string;
  /** Which one, where the list shows a row twice (a pinned task, and its place in the list). */
  nth: number;
  /** Its top from the box's, px. */
  top: number;
}
export type RowList = 'home' | 'org';

const LISTS: Record<RowList, { box: string; rows: string; id: string }> = {
  home: { box: '#home-task-navigation .home-navigation-scroll', rows: '[data-task-id]', id: 'data-task-id' },
  org: { box: '.org-list-scroll', rows: '[data-key]', id: 'data-key' },
};
export const ROW_LISTS = Object.keys(LISTS) as RowList[];

/** Home's box that scrolls: the whole stack, or the one list in it. */
export const homeScroller = (el: HTMLElement): HTMLElement => (el.classList.contains('is-stacked') ? el : el.querySelector<HTMLElement>('.todo-panel-list, .todo-pinned-list-scroll') ?? el);

/** The box whose place comes back, or null: the list is not on the page. */
export function rowBox(name: RowList, doc: Document = document): HTMLElement | null {
  const el = doc.querySelector<HTMLElement>(LISTS[name].box);
  return el && name === 'home' ? homeScroller(el) : el;
}

function rowsOf(name: RowList, box: HTMLElement): HTMLElement[] { return Array.from(box.querySelectorAll<HTMLElement>(LISTS[name].rows)); }

/** The first row whose top shows, else the one cut by the box's top; null: it stands at its start, or has no row. */
export function rowPlace(name: RowList, box: HTMLElement): RowPlace | null {
  if (box.scrollTop <= 1) return null;
  const edge = box.getBoundingClientRect().top, rows = rowsOf(name, box), { id } = LISTS[name];
  let cut: RowPlace | null = null;
  const seen = new Map<string, number>();
  for (const el of rows) {
    const key = el.getAttribute(id)!, nth = seen.get(key) ?? 0;
    seen.set(key, nth + 1);
    const { top, height } = el.getBoundingClientRect();
    if (height === 0 || top + height <= edge) continue;
    const place = { id: key, nth, top: top - edge };
    if (top >= edge - 1) return place;
    cut ??= place;
  }
  return cut;
}

/** How far `place`'s row stands below where it stood; null: it is not in the list now. */
export function rowOff(name: RowList, box: HTMLElement, place: RowPlace): number | null {
  const same = rowsOf(name, box).filter((el) => el.getAttribute(LISTS[name].id) === place.id);
  const el = same[place.nth] ?? same[0];
  return el && el.getClientRects().length > 0 ? el.getBoundingClientRect().top - box.getBoundingClientRect().top - place.top : null;
}

/** After a move of its own, before its check: where the page before had this list. */
function keptRow(name: RowList): RowPlace | null {
  try {
    const note = JSON.parse(sessionStorage.getItem(SELF_MOVE_NOTE_KEY) ?? 'null') as { look?: { rows?: Partial<Record<RowList, RowPlace>> } } | null;
    return note?.look?.rows?.[name] ?? null;
  } catch { return null; }
}

/** Puts the list's row back where the page before the move had it. False: no move, or the row is gone; the caller's own pixels hold. */
export function backToRow(name: RowList, box: HTMLElement): boolean {
  const place = keptRow(name), off = place && rowOff(name, box, place);
  if (off === null) return false;
  // The list's scroll keeper is told (keeper-box-scrolls-marked.test.ts).
  markProgrammaticScroll(box);
  box.scrollTop += off;
  return true;
}
