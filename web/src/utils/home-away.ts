/**
 * How Home hides while another page shows, and how a reader tells.
 *
 * Home stays mounted behind every other page (App.tsx), collapsed to no height under
 * `.main-page-wrapper-hidden`. Today that wrapper is `visibility: hidden`. In the macOS app WebKit
 * makes a scroll box a scrolling-tree node only while its `visibility` is visible, so every visit to
 * another page took down the node of every Home scroll box and built a new one on the way back; a
 * box the reader had scrolled by wheel left its node behind for good each time, with its layers and
 * tiles (utils/wheel-scrolled.ts). With the experiment stable_chat_scrollers on, the wrapper stays
 * `visibility: visible` and is see-through instead (`opacity: 0`, also over its fixed sheets, which
 * its zero height does not clip) and `inert` (no focus, no pointer, no find, no accessibility tree),
 * so its scroll boxes stay what they are while it is away. Nothing on screen differs.
 *
 * A check that must not count hidden Home as shown reads the class (`insideAwayHome`), never
 * `visibility` alone: with the experiment on, hidden Home is visible by that measure.
 */

export const HOME_AWAY_CLASS = 'main-page-wrapper-hidden';
/** With HOME_AWAY_CLASS: hidden by opacity and inert, its scroll boxes kept (globals.css). */
export const HOME_AWAY_KEPT_CLASS = 'main-page-wrapper-kept-scrollers';

/** The wrapper's class while Home is away. */
export function homeAwayClass(keepScrollers: boolean): string {
  return keepScrollers ? `main-page-wrapper ${HOME_AWAY_CLASS} ${HOME_AWAY_KEPT_CLASS}` : `main-page-wrapper ${HOME_AWAY_CLASS}`;
}

/** Inside Home while another page shows (either way of hiding it). */
export function insideAwayHome(el: Pick<Element, 'closest'> | null | undefined): boolean {
  return !!el?.closest?.(`.${HOME_AWAY_CLASS}`);
}
