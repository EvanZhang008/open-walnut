/**
 * How Home hides while another page shows, and how a reader tells.
 *
 * Home stays mounted behind every other page (App.tsx), so its chats, drafts and scroll places
 * stay; `.main-page-wrapper-hidden` takes it away. How it is hidden decides what a page switch
 * costs, and what the Mac app keeps:
 *
 * - No inherited property. `visibility: hidden` (and `pointer-events`, `inert`, `opacity` in
 *   WebKit) on the wrapper gave each of Home's 17,000 elements a new computed style, a style recalc
 *   of the whole page on every switch, both ways: on the user's page 650 to 750 ms in Chromium and
 *   800 to 1,100 ms in WebKit on a dev host (2026-12-10, page-switch-budget.spec.ts), the 573 to
 *   812 ms "slow commit" his Mac logged on every return to Home. So the wrapper keeps the size it
 *   had and takes no room (useHiddenHome), and a transform moves it, fixed boxes too, far up and
 *   left of the window: nothing of it is painted, hit or in view. (Measured too: clip-path is as
 *   cheap but leaves it in view for an IntersectionObserver; opacity and content-visibility restyle
 *   the whole page in WebKit; display: none rebuilds it on return.)
 * - Every box in it measures what it is. A chat that grows while Home is away keeps its reader's
 *   place by its rows' places in its box, and a toolbar fits its buttons by their widths; drawn at
 *   no size (scale(0)) every box measured 0, and such code wrote wrong places and fits while away
 *   (2026-12-11: a reader 331 px off, on another row).
 * - Its scroll boxes stay what they are. In the macOS app WebKit makes a scroll box a
 *   scrolling-tree node only while its `visibility` is visible, so hiding Home by visibility took
 *   down the node of every Home scroll box on each visit to another page and built a new one on the
 *   way back; a box the reader had scrolled by wheel left its node behind for good each time, with
 *   its layers and tiles (utils/wheel-scrolled.ts). Moved, every box stays the same element, a
 *   scroll container at its own size and place, visible to the engine.
 *
 * What visibility did for free is done by hand: Home is out of the accessibility tree
 * (aria-hidden, App.tsx), its focus leaves when it hides, focus that reaches it while it is away
 * goes back or on and scrolls nothing, a copy leaves its words out, and what it had in the top
 * layer leaves with it (useHiddenHome). A check that must not count hidden Home as shown reads the
 * class (`insideAwayHome`), never its computed visibility, which reads `visible`
 * (tests/web/home-away-kept-scrollers.test.ts); Walnut's page find does (page-find.ts). Not done:
 * a browser's own find, from its menu, still counts Home's words, as with the experiment's opacity.
 */
import { tabStops } from '@/hooks/useDialogFocus';

export const HOME_AWAY_CLASS = 'main-page-wrapper-hidden';
const AWAY = `.${HOME_AWAY_CLASS}`;

/** Inside Home while another page shows. */
export function insideAwayHome(el: Pick<Element, 'closest'> | null | undefined): boolean {
  return !!el?.closest?.(AWAY);
}

const TABBABLE = 'a[href], area[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), iframe, [contenteditable=""], [contenteditable="true"], [tabindex]';

/** The tab stops outside `home`, in document order, that are on the page (a page's editor too). */
export function tabStopsOutside(home: Element): HTMLElement[] {
  // Hidden Home's own stops left out by the selector, before any is measured.
  return tabStops(document, `:is(${TABBABLE}):not(${AWAY} *)`).filter((el) => el.tabIndex >= 0 && !home.contains(el));
}

const FOLLOWING = 4; // Node.DOCUMENT_POSITION_FOLLOWING

/** Where a Tab that landed in hidden Home goes on to: the next stop past it, the same way. */
export function stopPast(home: Element, stops: readonly HTMLElement[], back: boolean): HTMLElement | null {
  const after = (el: Element) => (home.compareDocumentPosition(el) & FOLLOWING) !== 0;
  if (back) {
    const before = stops.filter((el) => !after(el));
    return before[before.length - 1] ?? stops[stops.length - 1] ?? null;
  }
  return stops.find(after) ?? stops[0] ?? null;
}
