/**
 * The floating update notice (the phone layout, which has no slot for it: update-notice-dock.ts) sits
 * just above the chat composer on screen, never on it. Its CSS place (globals.css, 76px above the
 * window's bottom) is where the composer's first line is on a task's page, so the notice covered the
 * field's placeholder (2026-12-24). With no composer on screen the CSS place holds.
 *
 * Measured, not a fixed number: the composer grows with what is typed in it, carries strips above its
 * field and rides up with the keyboard. One read per change, never per frame.
 */
import { useLayoutEffect } from 'react';
import { whenPressServed } from '@/utils/press-served';

/** Every chat composer's own wrapper (SessionPanel, the draft panels, the tree's split). */
export const COMPOSERS = '.session-panel-input';
/** The room between the composer's top edge and the notice. */
export const GAP_PX = 6;
/** The layouts that float the notice (globals.css, the notice's phone rule): the same query. */
export const FLOAT_QUERY = '(max-width: 768px), (pointer: coarse) and (max-height: 500px)';
/** The least time between two reads of the page. */
const READ_EVERY_MS = 200;

export interface Box { top: number; bottom: number; left: number; right: number; width: number; height: number }

/**
 * How far from the window's bottom the notice's bottom edge goes: GAP_PX above the highest composer
 * that is drawn and reaches into the band the notice would stand in (`band`: from the notice's CSS top
 * edge to the window's bottom), or null when none does (the CSS place holds). Pure.
 */
export function bottomAbove(composers: readonly Box[], band: { top: number }, windowHeight: number): number | null {
  const under = composers.filter((c) => c.width > 0 && c.height > 0 && c.bottom > band.top && c.top < windowHeight);
  if (!under.length) return null;
  return Math.max(0, windowHeight - Math.min(...under.map((c) => c.top)) + GAP_PX);
}

/** Keeps `pill` (the floating notice, null when it is docked or hidden) above the composer on screen. */
export function useFloatAboveComposer(pill: HTMLElement | null): void {
  useLayoutEffect(() => {
    if (!pill || typeof window === 'undefined' || !window.matchMedia) return;
    const media = window.matchMedia(FLOAT_QUERY);
    let timer: number | undefined;
    let last = 0;
    let gone = false;
    const place = () => {
      timer = undefined;
      last = Date.now();
      // Read at its CSS place: the band is where the notice stands with no composer under it.
      pill.style.removeProperty('bottom');
      if (!media.matches) return;
      const at = pill.getBoundingClientRect();
      const composers = Array.from(document.querySelectorAll<HTMLElement>(COMPOSERS));
      // A composer that grows with what he types moves its top edge: watched, each one once.
      for (const c of composers) sized?.observe(c);
      const boxes = composers.map((c) => c.getBoundingClientRect());
      const bottom = bottomAbove(boxes, { top: at.top - GAP_PX }, window.innerHeight);
      if (bottom !== null) pill.style.bottom = `${bottom}px`;
    };
    const soon = () => {
      if (timer !== undefined) return;
      // A page switch's commit is a change it watches: read before that page's first frame, it laid the page out there.
      timer = window.setTimeout(() => whenPressServed('update notice', pill, () => { if (!gone) place(); }), Math.max(0, READ_EVERY_MS - (Date.now() - last)));
    };
    // A composer drawn, taken away or grown; the window or the keyboard resized.
    const drawn = new MutationObserver(soon);
    drawn.observe(document.body, { childList: true, subtree: true });
    const sized = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(soon) : null;
    place();
    window.addEventListener('resize', soon);
    window.visualViewport?.addEventListener('resize', soon);
    media.addEventListener('change', soon);
    return () => {
      gone = true;
      drawn.disconnect();
      sized?.disconnect();
      window.removeEventListener('resize', soon);
      window.visualViewport?.removeEventListener('resize', soon);
      media.removeEventListener('change', soon);
      if (timer !== undefined) window.clearTimeout(timer);
      pill.style.removeProperty('bottom');
    };
  }, [pill]);
}
