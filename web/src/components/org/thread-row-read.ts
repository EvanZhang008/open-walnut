/**
 * Which row of a Threads list he reads, off the page: the one its place is kept by and put back by
 * (thread-cards-tree.tsx), and the one a page that moved itself to a newer build is judged by
 * (utils/self-move-page.ts). One reader for both: judged by another row than the one put back, a list
 * that came back right read as lost (2026-12-28, a review: the card cut by the top edge, folded meanwhile).
 */
import { barEndOf, firstShown, rowReadIn } from './thread-list-read';
import type { PlacedPart, PlacedView, ViewPlace } from './thread-cards-tree-model';
import { partsIn, standsNow, type PlaceRow } from './view-place-parts';

/**
 * Every row of the list `root` that is a thread's card, title or folded line, in the order drawn:
 * never a Watching copy, a list drawn inside a card, or a merged record's line (it takes no place in
 * the staged drawing, cards-soon.tsx, so the list cannot come back at it).
 */
const CARD_ROWS = 'li.org-thread[data-thread-id]:not([data-copy]):not(.is-merged), li.org-thread-folded[data-thread-id]:not([data-copy])';
/** The task below a row's record is from (a thread moved down keeps a pointer here under the same id). */
export const ownerOfRow = (el: Element): string | undefined => el.getAttribute('data-owner') ?? undefined;
export const cardRowsOf = (root: Element): HTMLElement[] => Array.from(root.querySelectorAll<HTMLElement>(CARD_ROWS)).filter((el) => el.closest('[data-testid="org-threads"]') === root);

/** The items of Time by conversation (ThreadTimeList.tsx), in the order drawn: each named by its own id. */
const itemRowsOf = (root: Element): HTMLElement[] => Array.from(root.querySelectorAll<HTMLElement>('.thread-time-item[data-group]'));
/**
 * What he reads by in `view`: its cards (the Tree's rows are the cards' folded lines, so the same
 * rows), or its conversations. The Tree's place at rest is a row too, as the List's is a card: read
 * as the list's pixels only, a Tree whose rows above came back taller or shorter after a reload
 * stood 342 px from the row he read (2026-12-24, a list of 400 threads). A row he pressed is still
 * the row his leave is read by (thread-cards-tree.tsx readPlace).
 */
export const READ_BY: Record<PlacedView, { rows: (root: Element) => HTMLElement[]; id: string }> = {
  list: { rows: cardRowsOf, id: 'data-thread-id' }, tree: { rows: cardRowsOf, id: 'data-thread-id' }, 'time-thread': { rows: cardRowsOf, id: 'data-thread-id' }, 'time-conversation': { rows: itemRowsOf, id: 'data-group' },
  // One thing, filling the pane: it has no place in a list to come back to.
  card: { rows: () => [], id: 'data-thread-id' },
};

/** The row he reads in `view` of the list `root` (rowReadIn), below its bar row, with how far its top stands from `edge` (the box's top; `end`: its bottom). */
export function rowRead(view: PlacedView, root: Element, edge: number, end: number): ViewPlace['row'] | null {
  const by = READ_BY[view];
  const below = barEndOf(root) ?? edge;
  const rows = by.rows(root).map((el) => { const r = el.getBoundingClientRect(); return { el, id: el.getAttribute(by.id)!, owner: ownerOfRow(el), top: r.top, bottom: r.bottom }; });
  // One he is writing in, its top in view, is the one he reads: another in view may come back shorter, and its field would move. In the Time
  // view its top may be above the view too (a decision taller than a phone's pane).
  const inTime = view.startsWith('time-');
  const writes = rows.find((r) => (inTime ? r.bottom > below : r.top >= below - 1) && r.top < end && [...r.el.querySelectorAll('textarea')].some((f) => f.value.trim()));
  const row = writes ?? rowReadIn(rows, below, end);
  const from = firstShown(rows, below);
  return row ? { id: row.id, offset: row.top - edge, ...(row.owner ? { owner: row.owner } : {}), ...(from && from !== row ? { from: from.id } : {}) } : null;
}

/** The rows of the view with what each is known by; none in the Tree, whose rows are lines with nothing in them. */
const placeRows = (view: PlacedView, root: Element): PlaceRow[] => (view === 'tree' ? [] : READ_BY[view].rows(root).map((el) => ({ el, id: el.getAttribute(READ_BY[view].id)!, owner: ownerOfRow(el) })));

/** What he sees inside the cards of `view` with `row` the one he reads (view-place-parts.ts): a list drawn anew comes back by it before the row. */
export const partsRead = (view: PlacedView, root: Element, edge: number, end: number, row: NonNullable<ViewPlace['row']>): PlacedPart[] => partsIn(placeRows(view, root), row, barEndOf(root) ?? edge, edge, end);

/** Where the part it comes back by stands from `edge` now (`top`), and where it is to stand (`offset`); null: none of them is drawn. */
export const partStands = (view: PlacedView, root: Element, edge: number, height: number, parts: readonly PlacedPart[]): { top: number; offset: number } | null => standsNow(parts, root, placeRows(view, root), edge, height);

/** How far `row`'s top stands from `edge` in the list `root` now; null: it is not on the page. */
export function rowOffset(view: PlacedView, root: Element, edge: number, row: NonNullable<ViewPlace['row']>): number | null {
  const by = READ_BY[view];
  const el = by.rows(root).find((r) => r.getAttribute(by.id) === row.id && ownerOfRow(r) === row.owner);
  return el ? el.getBoundingClientRect().top - edge : null;
}
