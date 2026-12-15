/**
 * scrollbar-press — whether a press is on an element's own scrollbar: aimed at the element itself (not
 * a node in it) and outside its client box, on the sides its scrollbars take (its end, its foot). Its
 * padding and the room between or below its rows hit the element itself too, inside that box: no
 * scrollbar. The root's client box is the viewport. The one rule for every press read this way: the
 * home list's scroll keeper (hooks/scroll-anchor-changes.ts), the chat's reader anchor
 * (components/sessions/reader-anchor.ts) and the selection echo (utils/selection-echo.ts).
 *
 * Not told: an overlay scrollbar (WebKit on macOS with its default setting, the Mac app's, and a
 * phone) is drawn over the client box, so a press on it reads as one on the padding under it: there
 * this rule tells almost nothing. A box in a right-to-left page, its scrollbar at its start, reads as
 * no scrollbar. And a box that keeps its gutter with nothing to scroll (`scrollbar-gutter: stable`,
 * the home list's) reads a press on that empty gutter as one on its scrollbar.
 *
 * It reads the element's box only for a press aimed at the element itself, never for one on a node in it.
 */
import { clientBoxOf } from './blank-press';

export function pressOnScrollbar(e: Event, el: Element): boolean {
  if (e.target !== el || !('clientX' in e)) return false;
  const { clientX: x, clientY: y } = e as MouseEvent;
  if (el === el.ownerDocument.documentElement) return x >= el.clientWidth || y >= el.clientHeight;
  // An inline box has no client box, and no scrollbar.
  if (el.clientWidth === 0) return false;
  const client = clientBoxOf(el);
  return x >= client.right || y >= client.bottom;
}
