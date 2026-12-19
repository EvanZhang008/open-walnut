/**
 * The room the notice stack covers at the window's bottom, given to every box that asks for it
 * (corner-stack.tsx publishes it, corner-stack.css says who asks and why).
 *
 * A box asks in its own CSS rule by reading `var(--corner-stack-room, 0px)` in its bottom padding or
 * its last grid row. The property is registered as not inherited (`@property` in corner-stack.css),
 * and while the stack covers something this module sets it inline on the asking boxes themselves
 * (ROOM_BOXES); with the stack empty it takes it off them again. Every page's own cascade stays as
 * it is (a rule that gives a page no room still wins), and only those boxes restyle.
 *
 * A spacer after a box's last row (`::after`, where bottom padding would lift a control stuck to
 * the box's bottom edge or change the box's size) reads `var(--corner-stack-spacer, 0px)`, an
 * ordinary inherited variable set on its box (SPACER_BOXES): WebKit 26 gives a pseudo-element
 * nothing of a property that is not inherited, `inherit` included, so it restyles what is inside
 * those few boxes too.
 *
 * Why not one stylesheet that gives the room (a copy of each asking rule, or one rule setting the
 * property on the boxes): in WebKit, the Mac app's engine, any change to a stylesheet, its text or
 * one rule's declaration alike, restyles the whole document. Measured 2026-11-17 on a
 * 55,000-element Tasks table (docs/reference/notification-lifecycle.md), per change: about 1.3s
 * in WebKit for a sheet, 0.2s set on the box; in Chromium about 20ms for a sheet, 70ms set on the
 * box, and 250ms to 300ms for an inherited variable on <html> or a scroller.
 */
import { STACK_ROOM_VAR, STACK_SPACER_VAR } from './corner-stack-width';

/**
 * Every box whose CSS rule reads the room, by that rule's selector. tests/web/corner-stack-guard.test.ts
 * holds this list to the CSS, both ways.
 */
export const ROOM_BOXES = [
  '.app-content-area',
  '.apps-page',
  '.cal-grid-scroll',
  '.cal-rail-scroll',
  '.global-notes-body .global-notes-editor-inline .tiptap',
  '.home-navigation-scroll',
  '.mail-accounts-scroll',
  '.mail-rows',
  '.memory-tree-sections',
  '.notes-tree-body',
  '.org-detail-body-team',
  '.org-list-scroll',
  '.pw-app',
  '.pw-gate',
  '.pw-rows',
  '.pw-side',
  '.settings-container .settings-nav-list',
  '.settings-container .settings-pane.settings-content',
  '.tp-rail-scroll',
  '.tp-table-scroll',
] as const;

/** Every box whose `::after` spacer reads the room, by the spacer rule's selector without `::after`. */
export const SPACER_BOXES = [
  '.first-use-in-tasks .first-use-setup',
  '.first-use-in-tasks ~ .home-navigation-scroll',
  '.notes-editor-content',
  '.notes-split-view:not(.notes-has-active) > .notes-editor-pane > .notes-editor-body',
  '.plugin-native-app',
] as const;

/**
 * The spacer boxes that hold a plugin's App: what is in them is the App's, not Walnut's. An App
 * either scrolls in its box, and takes the spacer like any page, or fills the box and scrolls
 * inside itself. After an App that fills its box a spacer has nothing to clear: it only adds its
 * own height of scroll to a box that had none, so a wheel push moves the whole App up and the
 * page's ground shows under it (2026-12-01, the user, a notice up over a chat App: "the bottom has
 * some big white"). Such a box is left without one (appFillsBox), read again at every look, so an
 * App declares nothing and one that changes shape is followed. tests/web/corner-stack-app-box.test.ts
 * holds every box that draws a plugin (PluginBounds) to this list.
 */
export const APP_BOXES = ['.plugin-native-app'] as const;

/** How far apart (px) an App's end and its box's end may be and still be the same place. */
export const FILL_SLACK_PX = 1;

/** True when what is in a box ends where the box ends: it fills the box. Both from the box's top. */
export function fillsBox(contentEnd: number, boxEnd: number): boolean {
  return Math.abs(contentEnd - boxEnd) <= FILL_SLACK_PX;
}

/**
 * Where what is in flow in `parent` ends, from `top` (px). An element out of the flow (pinned, or
 * stuck to an edge while its siblings scroll) ends nowhere of its own, and one that draws no box
 * (`display: contents`) ends where its own children do.
 */
function flowEnd(parent: Element, top: number): number {
  let end = 0;
  for (const child of parent.children) {
    const style = getComputedStyle(child);
    if (style.position === 'fixed' || style.position === 'absolute' || style.position === 'sticky') continue;
    end = Math.max(end, style.display === 'contents' ? flowEnd(child, top) : child.getBoundingClientRect().bottom - top);
  }
  return end;
}

/**
 * True for an App's box whose App fills it. Read from the App's own elements in the box, never from
 * how far the box scrolls, so the answer is the same with the spacer there or not, against the
 * box's inner end (its bottom padding left out). A few reads, no write. It takes the box's height
 * as given (the content area's), and an App as tall as its box whose content spills out of it
 * unclipped reads as filled: a spacer at the App's end, inside that spill, cleared nothing there
 * either.
 */
function appFillsBox(box: HTMLElement): boolean {
  if (!APP_BOXES.some((selector) => box.matches(selector))) return false;
  const top = box.getBoundingClientRect().top + box.clientTop - box.scrollTop;
  return fillsBox(flowEnd(box, top), box.clientHeight - (parseFloat(getComputedStyle(box).paddingBottom) || 0));
}

/** One kind of asking box: where it is found and the variable it reads. */
interface Kind { name: string; live: { selector: string; list: HTMLCollectionOf<Element> }[] | null; given: HTMLElement[] }
const KINDS: [readonly string[], Kind][] = [
  [ROOM_BOXES, { name: STACK_ROOM_VAR, live: null, given: [] }],
  [SPACER_BOXES, { name: STACK_SPACER_VAR, live: null, given: [] }],
];

/** The boxes of one kind on the page now, each found by the class its selector ends in (a list the
 *  browser keeps live and cheap to read). */
function boxesOf(selectors: readonly string[], kind: Kind): HTMLElement[] {
  kind.live ??= selectors.map((selector) => ({ selector, list: document.getElementsByClassName(/\.([\w-]+)$/.exec(selector)![1]!) }));
  const out: HTMLElement[] = [];
  for (const { selector, list } of kind.live) {
    for (const el of list) if (el instanceof HTMLElement && el.matches(selector)) out.push(el);
  }
  return out;
}

/**
 * Gives every asking box on the page `px` of room (0: none, taken off every box). Cheap to call
 * often: it writes only a box whose value differs, so a box a route mounted since gets it on the
 * next call and the rest are left alone. An App's box asks only while its App does not fill it
 * (APP_BOXES).
 */
export function giveStackRoom(px: number): void {
  const value = `${px}px`;
  // Every read (which boxes ask, which App fills its box) before the first write, so no layout runs
  // in between. A box whose App fills it asks for nothing, and loses what it was given before.
  const asking = KINDS.map(([selectors, kind]) => (px > 0 ? boxesOf(selectors, kind).filter((el) => !appFillsBox(el)) : []));
  KINDS.forEach(([, kind], i) => {
    const boxes = asking[i]!;
    const keep = new Set(boxes);
    for (const el of kind.given) if (!keep.has(el)) el.style.removeProperty(kind.name);
    for (const el of boxes) if (el.style.getPropertyValue(kind.name) !== value) el.style.setProperty(kind.name, value);
    kind.given = boxes;
  });
}
