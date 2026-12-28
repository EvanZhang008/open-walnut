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
 * The most of its list's view the row may take and still be kept at the top while he reads. Of a row
 * that takes more (a short pane: the Org page's side bar stacked above the chat at 390 px, its view
 * 339 px, its row with the count, List / Tree and the older cards' line 140 px of that) the lines he
 * needs least scroll away with the cards (barStays): kept whole, the cards had about 60 % of the pane.
 */
export const BAR_KEPT_SHARE = 0.25;
/**
 * The same in a narrow list whose cards keep their own name and a message's keys in his view
 * (threads_keys_below, up to its narrow layout's width, thread-keys-below.css): what else stays there comes out of
 * the words' room. The count and List / Tree stay; the older cards' line scrolls away
 * (2026-12-23, QA at 390 x 844: with it kept the words had 41 % of the window). With the band on top it is still under what that line
 * makes of the row (130 px of 690): the row is List / Tree alone until the threads load, and grows from there.
 */
export const BAR_KEPT_SHARE_NARROW = 0.12;
export const BAR_NARROW_PX = 640;
/**
 * The most of the view the count and the view keys alone may take: more than the row with its other lines, for
 * without them he can change the view at the list's start only (barStays). Their 52 px on a phone stay in a view 156 px tall.
 */
export const BAR_KEYS_SHARE = 1 / 3;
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

/** How the row stands while he reads: `level`, what of it scrolls away (barStays); `tucks`, how tall that is with its gaps (px). */
export interface BarStay { level: 0 | 1 | 2 | 3; tucks: number }

/**
 * Which lines of the row stay at the top of a list's view `viewPx` tall, the row being `rowPx` tall.
 * What takes too much room goes a line at a time, the keys of the views last: 0, all of it stays; 1,
 * the sweep's lines under the count scroll away (`older` px with their gaps); 2, the Time view's By
 * thread / By conversation too (`way`); 3, not even the count and the keys fit (BAR_KEYS_SHARE), so the
 * whole row is the list's first row. A key he had to scroll up to lost him his place: the view he left was read at the
 * list's top, never at the card he was typing in (2026-12-24, 390 px wide, the older cards' line in the
 * row: 6,300 px away after List and back to Time). `was`: the level now, when only the row changed
 * size (barKeptAtTop); `asKept`: a narrow list, decided afresh as if kept. There the older cards' line never
 * stays, however tall the view: with the thread's name and the Request's under it the words had 60 % of a 844 px
 * window (2026-12-25). Pure.
 */
export function barStays(rowPx: number, older: number, way: number, viewPx: number, was: BarStay['level'] | undefined, asKept: boolean, most = BAR_KEPT_SHARE): BarStay {
  for (const [level, tucks] of [[0, 0], [1, older], [2, older + way]] as const) {
    if (asKept && older > 0 && level === 0) continue;
    const share = tucks === older + way ? Math.max(most, BAR_KEYS_SHARE) : most;
    if (barKeptAtTop(rowPx - tucks, viewPx, was === undefined ? asKept || undefined : was <= level, share)) return { level, tucks };
  }
  return { level: 3, tucks: 0 };
}

/** On the kept row while some of its lines scroll away: how tall they are (px). Their place is in the row, so its own height still counts them. */
export const BAR_TUCKS = 'data-tucks';
/**
 * On the narrow row over lighter cards: how far the line that says where he is reaches under it (px; ThreadLightWhere.tsx, 30 px tall,
 * 2 of them the row's own, thread-light-bar.css). It comes and goes as he scrolls, so its room is a part of the row for every jump.
 */
export const BAR_LINE = 'data-bar-line';
export const LIGHT_LINE = 28;
export const barLinePx = (bar: HTMLElement): number => Number(bar.getAttribute(BAR_LINE)) || 0;
/** On the row while that line shows. */
export const BAR_LINE_ON = 'data-bar-line-on';
/** How tall the row `bar` is where it is kept at the top: without the lines that scroll away, with the room of the line under it. */
export const barPinnedPx = (bar: HTMLElement): number => bar.offsetHeight - (Number(bar.getAttribute(BAR_TUCKS)) || 0) + barLinePx(bar);
/** Where what the row covers of the list now ends (the window's px): its bottom, or that of the line under it while it shows. */
export const barEnd = (bar: HTMLElement): number => bar.getBoundingClientRect().bottom + (bar.hasAttribute(BAR_LINE_ON) ? barLinePx(bar) : 0);
/** Whether the row has left its own place, the first row of its list under the list's top padding (`pad`): cards are scrolled under it. */
export function barStuck(bar: HTMLElement, pad?: number): boolean {
  const list = bar.parentElement;
  return !!list && bar.getBoundingClientRect().top - (list.getBoundingClientRect().top + list.clientTop + (pad ?? (parseFloat(getComputedStyle(list).paddingTop) || 0))) > 0.5;
}

/**
 * The list's bar row as drawn, kept at the top or not (the one to find a key of the row in; what
 * covers the list's top is thread-focus.ts listBarOf, a kept row only), or null.
 */
export const listRowOf = (root: Element): HTMLElement | null => Array.from(root.children).find((el): el is HTMLElement => el.classList.contains(BAR_ROW) && el.getAttribute('data-testid') === 'thread-list-bar') ?? null;

/** How far the list must scroll up for the row's own place to be in view, when `to` is in a line of it that scrolled away; else 0. */
function tuckedShort(bar: HTMLElement, list: HTMLElement, to: Element): number {
  const tucks = Number(bar.getAttribute(BAR_TUCKS)) || 0;
  const line = tucks ? to.closest('.thread-sweep > p, .thread-list-bar-line, .thread-list-bar-keys') : null;
  if (!line || getComputedStyle(line).position === 'sticky') return 0;
  const own = list.getBoundingClientRect().top + list.clientTop + (parseFloat(getComputedStyle(list).paddingTop) || 0);
  return bar.getBoundingClientRect().top + tucks - own;
}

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
 * pointer cannot press what the row covers. A line of the row that scrolled away (BAR_TUCKS) is under
 * the lines that stay: a key of it brings the row's own place back, at the list's start. The list's keepers are told: a scroll done for him at his
 * own key. Returns the stop.
 */
export function keepTabFocusBelowBar(bar: HTMLElement, box: HTMLElement): () => void {
  const list = bar.parentElement;
  if (!list || typeof performance === 'undefined') return () => {};
  let tabAt = -Infinity;
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Tab') tabAt = performance.now(); };
  const onFocus = (e: FocusEvent) => {
    const to = e.target;
    if (!(to instanceof HTMLElement) || performance.now() - tabAt > TAB_MS || !bar.isConnected) return;
    // No further than the list's start: with nothing to scroll no keeper is told of a scroll that does not come.
    // Scrolled up, the line under the row may come: what he tabbed to stands clear of its room too.
    const under = to.getBoundingClientRect().top, covered = barEnd(bar) + TAB_GAP > under;
    const short = Math.min(box.scrollTop, bar.contains(to) ? tuckedShort(bar, list, to) : covered ? bar.getBoundingClientRect().bottom + barLinePx(bar) + TAB_GAP - under : 0);
    if (short > 0) { tellKeepers(box); markProgrammaticScroll(box); box.scrollTop -= short; }
  };
  document.addEventListener('keydown', onKey, true);
  list.addEventListener('focusin', onFocus);
  return () => { document.removeEventListener('keydown', onKey, true); list.removeEventListener('focusin', onFocus); };
}
