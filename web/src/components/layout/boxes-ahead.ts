/**
 * The page's own boxes, read before a press changes the page under them.
 *
 * A session sheet going full screen is placed from two boxes that the sheet never moves: the page
 * column (`main`, --fullscreen-left) and the page row (--sheet-host-*). Both were read in the
 * commit, after the sheet had taken its full-screen class, and each write of one made the next read
 * lay the whole page out again: with eight chats drawn, a layout for the first, one for the second
 * and one for the frame itself (2026-12-31: some 100 ms of a press on a Mac).
 * So the press reads them first, while the page is laid out as it stands, and the commit it makes
 * places the sheet from those. They hold for the press alone: from the next frame on everyone reads
 * the page again, the row's own observer first (hooks/useSheetInHost.ts), which puts right a box
 * that did move.
 */
interface Ahead { boxes: Map<Element, DOMRect>; width: number; height: number }

let ahead: Ahead | null = null;

/** The boxes a full screen sheet is placed from: AppShell's page column and page row. */
const PLACED_FROM = 'main.main-content, .main-content-row';

/** Reads them now; `boxAhead` and `viewportAhead` answer from it until the next frame. */
export function readBoxesAhead(): void {
  // A page that draws no frame has nothing to end them by: everyone reads it as it stands.
  if (typeof requestAnimationFrame === 'undefined') return;
  const boxes = new Map<Element, DOMRect>();
  for (const el of document.querySelectorAll(PLACED_FROM)) boxes.set(el, el.getBoundingClientRect());
  const mine: Ahead = { boxes, ...viewport() };
  ahead = mine;
  requestAnimationFrame(() => { if (ahead === mine) ahead = null; });
}

export function boxAhead(el: Element): DOMRect {
  return ahead?.boxes.get(el) ?? el.getBoundingClientRect();
}

/** The box `position: fixed` is laid out in: the viewport without its scroll bars. */
export function viewportAhead(): { width: number; height: number } {
  return ahead ?? viewport();
}

function viewport(): { width: number; height: number } {
  return { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight };
}
