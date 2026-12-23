/**
 * A read of where a list stands, made while the page is at rest: after each frame in which a box
 * around the list scrolled, once that frame's layout is done (after-layout.ts).
 *
 * What a list keeps of its place (thread-cards-tree.tsx: the card he reads, where its top stands) was
 * read as the list left the page, inside the commit of the page switch: the page was dirty then, so
 * the walk to the scroll box and each box read laid the whole new page out (2026-12-23, Org > Home:
 * three layouts before the first frame). A place only changes when the box scrolls, so it is read
 * here, where a read costs little, and the leaving list stores what was read last.
 *
 * One passive listener on the document, in the capture phase (a scroll does not bubble), for the
 * scrolls of any box the list stands in; one read per frame however many scroll events it had. It
 * reads only: nothing here writes a scroll or a box.
 */
import { afterLayout } from '@/utils/after-layout';

/** Runs `read` after the layout of each frame in which a box around `el()` scrolled. Returns the stop. */
export function afterScrollOf(el: () => Element | null, read: () => void): () => void {
  if (typeof document === 'undefined') return () => {};
  let asked = false;
  let stopped = false;
  const onScroll = (e: Event): void => {
    if (asked) return;
    const here = el();
    const box = e.target;
    if (!here || !(box instanceof Node) || !box.contains(here)) return;
    asked = true;
    afterLayout(() => { asked = false; if (!stopped) read(); return undefined; });
  };
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });
  return () => { stopped = true; document.removeEventListener('scroll', onScroll, true); };
}
