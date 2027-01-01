/**
 * useMoreBelow: is anything of a scrolling list past its bottom edge, and is the list not already
 * scrolled down there? Put the answer on the box as `data-more="true"`: the overlay family fades the
 * foot of such a box (overlay-family.css), so a list cut by its height cap reads as a list that goes
 * on, not as one that ends on half a row.
 *
 * 2026-11-04: a context menu capped in a short window hid 42% of its items behind a flush-cut border.
 * 2026-11-22 audit: the slash command list cut its last row in half above "Refresh list".
 * A few pixels over is not more: under 12px below the fold the list reads as ending (no fade).
 *
 * A LAYOUT effect, so the attribute is on the box in the same paint the capped list first appears in,
 * read again on the next few frames and whenever the box resizes or scrolls: the cap often arrives
 * from a measured placement a commit later, and a single read then saw no overflow.
 *
 * `content`: the box's own rows change height while it stands (cards that load, fold or grow in a
 * pane), with no new deps to say so: each child of the box is watched too, and the children it gains.
 *
 * `solidFoot`: a row the list keeps at the foot of the view (position: sticky with a bottom, such as
 * a long card's own row of keys) is the foot while it stands there: a solid edge, not half a row, and
 * a fade over it would dim its keys. While one holds the foot there is nothing to fade. Such a row can
 * come to the foot or leave it with no scroll and no resize (a key that takes the place of a room its
 * own size), so any change in the rows' tree reads again, once a frame.
 */
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { useSetOnChange } from '@/hooks/useSetOnChange';
import { insideLayerRelease } from '@/utils/layer-release-mark';

/** Pixels below the fold that still read as the list's end, not as more rows. */
const SLACK = 12;

export function useMoreBelow(ref: RefObject<HTMLElement | null>, deps: readonly unknown[], opts: { content?: boolean; solidFoot?: boolean } = {}): boolean {
  const { content = false, solidFoot = false } = opts;
  // Read many times for one answer (four frames, every resize and scroll): set only when it changes.
  const [more, setMore] = useSetOnChange(false);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    // Less than SLACK px below is not "more": the fade (22px) would only dim the list's real last
    // line (2026-11-23 review: a mention palette 4px over its cap faded its closing status line).
    // Not read while the box's chat row is out of the layout (WebKit's layer release,
    // release-offscreen-layers.ts): every size there is 0, which reads as nothing below, and
    // the list would come back with no fade until the next read. The answer it had stands.
    const read = () => {
      if (insideLayerRelease(box)) return;
      const left = box.scrollHeight - box.clientHeight - box.scrollTop;
      setMore(left > SLACK && !(solidFoot && footHeld(box)));
    };
    read();
    let frame = 0;
    let left = 3;
    const tick = () => {
      read();
      if (left > 0) { left -= 1; frame = requestAnimationFrame(tick); }
    };
    frame = requestAnimationFrame(tick);
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(read) : null;
    observer?.observe(box);
    // The rows' own heights: a child that grows moves the fold without resizing the box. Observing
    // a child again is a no-op, so every change of the box's children watches them all.
    const watchRows = () => { for (const row of Array.from(box.children)) observer?.observe(row); };
    const rows = content && observer && typeof MutationObserver === 'function' ? new MutationObserver((changes) => {
      for (const c of changes) for (const gone of Array.from(c.removedNodes)) if (gone instanceof Element) observer.unobserve(gone);
      watchRows();
      read();
    }) : null;
    if (rows) { watchRows(); rows.observe(box, { childList: true }); }
    let again = 0;
    const soon = () => { if (!again) again = requestAnimationFrame(() => { again = 0; read(); }); };
    const tree = solidFoot && typeof MutationObserver === 'function' ? new MutationObserver(soon) : null;
    tree?.observe(box, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'hidden'] });
    box.addEventListener('scroll', read, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(again);
      left = 0;
      observer?.disconnect();
      rows?.disconnect();
      tree?.disconnect();
      box.removeEventListener('scroll', read);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, content, solidFoot]);
  return more;
}

/**
 * Whether a row of `box` kept at the foot of its view stands there now: what the box draws just
 * inside its bottom edge is, or is inside, a descendant that sticks to the bottom of the box (not of
 * a scroller of its own inside it). Read from the layout, so the list says nothing about which rows
 * those are; what lies over the box there (an open menu) is looked through.
 */
function footHeld(box: HTMLElement): boolean {
  const doc = box.ownerDocument;
  if (typeof doc.elementsFromPoint !== 'function') return false;
  const at = box.getBoundingClientRect();
  if (at.width <= 0 || at.height <= 0) return false;
  let el: Element | null = doc.elementsFromPoint(at.left + at.width / 2, at.bottom - 2).find((hit) => hit !== box && box.contains(hit)) ?? null;
  for (; el && el !== box; el = el.parentElement) {
    const cs = getComputedStyle(el);
    if (cs.position === 'sticky' && cs.bottom !== 'auto') return true;
    // What a sticky row sticks to: the nearest scroll container (a hidden overflow is one too).
    if (cs.overflowY === 'auto' || cs.overflowY === 'scroll' || cs.overflowY === 'hidden') return false;
  }
  return false;
}

/** A ref that never holds a box: what a list that is not cut watches (nothing). */
const NO_BOX: RefObject<HTMLElement | null> = { current: null };

/**
 * A pane's own list, cut by the pane's height (the Org rail above a chat): the ref of its scroller
 * (`boxRef`, or one made here) and the attribute to spread on it. Its rows change height while it
 * stands, so they are watched too, and a row kept at its foot is its foot (no fade over its keys).
 * `cut` false (the list runs to the window's foot) watches nothing and names nothing, so no fade of
 * another family (overlay-family.css) can read it.
 */
export function useCutListFade<T extends HTMLElement>(cut: boolean, boxRef?: RefObject<T | null>): { ref: RefObject<T | null>; more: { 'data-more'?: 'true' } } {
  const own = useRef<T | null>(null);
  const ref = boxRef ?? own;
  const more = useMoreBelow(cut ? ref : NO_BOX, [cut], { content: true, solidFoot: true });
  return { ref, more: cut && more ? { 'data-more': 'true' } : {} };
}
