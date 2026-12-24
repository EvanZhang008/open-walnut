/**
 * The bar row of a Threads list (ThreadListBar.tsx): whether it is drawn, whether it is kept at the
 * top of the list's view, and where a control he tabs to stands under it. Pure, the last part over
 * the DOM; the React file reads only this.
 */
import { tellKeepers } from '@/hooks/scroll-jump';
import { markProgrammaticScroll } from '@/utils/programmatic-scroll';

/** The row's class (styles/thread-list-bar.css). */
export const BAR_ROW = 'thread-list-bar';

/**
 * How the row is drawn:
 *  - 'bar': something is in it (the sweep's count, a key of the list). Kept at the top of the list's
 *    scroller, on the pane's ground, marked as the list's bar (thread-focus.ts LIST_BAR);
 *  - 'none': nothing is in it. No row at all.
 */
export type BarRowState = 'bar' | 'none';

/** The row's state: `sweep`, the sweep draws its count; `keys`, how many keys it holds. Pure. */
export const barRow = (sweep: boolean, keys: number): BarRowState => (sweep || keys > 0 ? 'bar' : 'none');

/**
 * The most of its list's view the row may take and still be kept at the top while he reads. A row
 * that takes more (a short pane: the Org page's side bar stacked above the chat at 390 px, its view
 * 339 px, its row with the count, List / Tree and the older cards' line 140 px of that) is the list's
 * first row and scrolls away with the cards: kept, the cards had about 60 % of the pane.
 */
export const BAR_KEPT_SHARE = 0.25;
/**
 * The same in a narrow list whose cards keep their own name and a message's keys in his view
 * (threads_keys_below, up to its narrow layout's width, thread-keys-below.css): what else stays there comes out of
 * the words' room. The count or List / Tree alone stays; with the older cards' line too the row scrolls away
 * (2026-12-23, QA at 390 x 844: the words had 41 % of the window). With the band on top it is still under what that line
 * makes of the row (130 px of 690): the row is List / Tree alone until the threads load, and grows from there.
 */
export const BAR_KEPT_SHARE_NARROW = 0.12;
export const BAR_NARROW_PX = 640;
/**
 * How far the row's own growth or shrinking may carry it past that share before it changes over: a
 * line that comes under its count or leaves while he reads (the row's height follows its lines, never
 * its keys or their words: thread-list-bar.css) never sends the row and the key he is about to press
 * out of his view (or back) in the same moment. A new view size or row width decides afresh: in a
 * narrow list, the Tree and Time too, as if kept (ThreadListBar.tsx), so up to its share and the band. By the bare share the same
 * two lines were kept after a reload and scrolled away once he opened the list whole (2026-12-24, 390 px wide).
 */
export const BAR_KEPT_BAND = 0.05;

/**
 * The row, `rowPx` tall, is kept at the top of a list's view `viewPx` tall (one not laid out yet:
 * kept, as before). `was`: whether it is kept now, when only the row changed size since (the view is
 * the same); then it changes over only past the band. `most`: its share. Pure.
 */
export function barKeptAtTop(rowPx: number, viewPx: number, was?: boolean, most = BAR_KEPT_SHARE): boolean {
  if (viewPx <= 0) return true;
  const share = was === undefined ? most : was ? most + BAR_KEPT_BAND : most - BAR_KEPT_BAND;
  return rowPx <= viewPx * share;
}

/**
 * The list's bar row as drawn, kept at the top or not (the one to find a key of the row in; what
 * covers the list's top is thread-focus.ts listBarOf, a kept row only), or null.
 */
export const listRowOf = (root: Element): HTMLElement | null => Array.from(root.children).find((el): el is HTMLElement => el.classList.contains(BAR_ROW) && el.getAttribute('data-testid') === 'thread-list-bar') ?? null;

/** The room a control he tabbed to keeps between itself and the row above it (px), as a jump to a card keeps (thread-focus.ts headRoomOf). */
const TAB_GAP = 8;
/** How long after a Tab key a focus that comes is the keyboard's (ms). */
const TAB_MS = 150;

/**
 * What he tabs to is never left under the row kept at the list's top. The row stands over the list's
 * scroller, so a control scrolled under it is "in view" for the browser: Shift+Tab onto it moved the
 * focus and scrolled nothing, and the focus stood where he could not see it (2026-12-20, in the Org
 * rail and on the Threads-only page alike, whose `scroll-padding-top` counts only its header). Here,
 * once per focus that a Tab key brought into the list `bar` is the row of: the view `box` scrolls up
 * by what the row covers of the control, and a little room. Only the keyboard's own focus: a focus
 * placed by script chose its place, and a
 * pointer cannot press what the row covers. The list's keepers are told: a scroll done for him at his
 * own key. Returns the stop.
 */
export function keepTabFocusBelowBar(bar: HTMLElement, box: HTMLElement): () => void {
  const list = bar.parentElement;
  if (!list || typeof performance === 'undefined') return () => {};
  let tabAt = -Infinity;
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Tab') tabAt = performance.now(); };
  const onFocus = (e: FocusEvent) => {
    const to = e.target;
    if (!(to instanceof HTMLElement) || performance.now() - tabAt > TAB_MS || bar.contains(to) || !bar.isConnected) return;
    const short = bar.getBoundingClientRect().bottom + TAB_GAP - to.getBoundingClientRect().top;
    if (short > 0) { tellKeepers(box); markProgrammaticScroll(box); box.scrollTop -= short; }
  };
  document.addEventListener('keydown', onKey, true);
  list.addEventListener('focusin', onFocus);
  return () => { document.removeEventListener('keydown', onKey, true); list.removeEventListener('focusin', onFocus); };
}
