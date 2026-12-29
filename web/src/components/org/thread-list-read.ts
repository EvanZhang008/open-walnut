/**
 * What a Threads list is read by off the page: the row it keeps over its cards and where that ends, the
 * titles that wait for their cards, and the row he reads. It imports nothing: the check of a page that
 * moved itself (utils/self-move-page.ts) is in every window's entry, and through the files these stood in
 * it brought a hundred others there. Each of those files hands them on, so the list's own code asks where
 * it always did.
 */

/** A card's stand-in, in either list (ThreadSoon, RequestSoon): its class. */
export const STAND_IN = '.is-soon';

/**
 * On the narrow row over lighter cards: how far the line that says where he is reaches under it (px; ThreadLightWhere.tsx, 30 px tall,
 * 2 of them the row's own, thread-light-bar.css). It comes and goes as he scrolls, so its room is a part of the row for every jump.
 */
export const BAR_LINE = 'data-bar-line';
export const barLinePx = (bar: HTMLElement): number => Number(bar.getAttribute(BAR_LINE)) || 0;
/** On the row while that line shows. */
export const BAR_LINE_ON = 'data-bar-line-on';
/** Where what the row covers of the list now ends (the window's px): its bottom, or that of the line under it while it shows. */
export const barEnd = (bar: HTMLElement): number => bar.getBoundingClientRect().bottom + (bar.hasAttribute(BAR_LINE_ON) ? barLinePx(bar) : 0);

/** On a row the list keeps at the top of its scroller over its cards (the list's bar row, ThreadListBar.tsx: the sweep's count, the list's keys). */
export const LIST_BAR = 'data-thread-list-bar';
/**
 * That row of the list `root`, or null: what is under it is covered, so a card's top and the view's
 * top are below it. The ONE lookup of it, and only among the root's own children: a list drawn inside
 * a card of this one keeps its bar to itself.
 */
export const listBarOf = (root: Element): HTMLElement | null => Array.from(root.children).find((el): el is HTMLElement => el.hasAttribute(LIST_BAR)) ?? null;
/** Where what that row covers of the list `root` now ends (the window's px); none kept there: undefined. The ONE place to ask it: what is over it is not in sight. */
export const barEndOf = (root: Element): number | undefined => { const bar = listBarOf(root); return bar ? barEnd(bar) : undefined; };

/**
 * The row he reads in a view: the first of `rows` (in the order drawn, their tops and bottoms in px)
 * that shows below `edge` (the bottom of what covers the view's top), or null with none. The List's
 * place is this card and the Tree's this row (a Tree row he pressed is the row his leave is read by). Pure.
 */
export function firstShown<T extends { top: number; bottom: number }>(rows: readonly T[], edge: number): T | null {
  return rows.find((r) => r.bottom > edge + 1) ?? null;
}

/**
 * The row a view's place is read by: the first whose head he sees in the upper half of the view (`edge` to `end`), else
 * the first that shows. A row cut by the edge may come back shorter or taller (words he sent from it, folded meanwhile),
 * and read by its top it moved every card under it (2026-12-24: the card he was typing in came back 330 px higher). Pure.
 */
export function rowReadIn<T extends { top: number; bottom: number }>(rows: readonly T[], edge: number, end: number): T | null {
  return rows.find((r) => r.top >= edge - 1 && r.top < (edge + end) / 2) ?? firstShown(rows, edge);
}
