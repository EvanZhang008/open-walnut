/**
 * The drawing editor takes a new size once its box stops changing, not at every step of a change.
 *
 * The editor sizes its two canvases to its whole box (at a 2560 px window and a Retina screen,
 * about 8 Mpx each, 32 MB of pixels), and every size change gives each a new backing store.
 * Dragging the chat divider beside a drawing changed the box at every frame: 163 size changes a
 * minute, 1,210 Mpx of new canvas, and the old surfaces stay charged to the page's graphics
 * memory a while in macOS WebKit (2026-12-07: an open drawing took the Mac app's page from 2348
 * to 3582 MB in 13 minutes). So the editor sits in a frame of its own: the frame follows the box
 * at once when the box changes after a quiet moment (a pane opening, a window resize), and while
 * the box keeps changing it keeps its last size, clipped, and follows when the changes stop.
 *
 * The box clips the frame for as long as it observes it, not only while a change goes on: the
 * frame lags its box by at least a frame on every change, and a frame held wider or taller than
 * its box spilled into the page's scroll box. For that frame (longer on a loaded machine) the page
 * drew its 6 px scrollbars and the drawing's whole top bar sat 6 px to the left (2026-12-09, the
 * walkthrough layout spec in CI). The editor's own root already clips at the frame's size
 * (`.excalidraw { overflow: hidden }`), so the clip only ever cuts a held frame.
 * tests/web/settled-size.test.ts holds both; tests/web/held-size-ratchet.test.ts keeps every
 * size copied from one box onto another here.
 */
import { useEffect, type RefObject } from 'react';
import { frameLater } from '@/utils/frame-later';

/** How long the box must stay the same size before the editor follows it, in ms. */
export const SETTLE_MS = 200;

/**
 * Holds `inner` at the size of `host`, following it once the box stops changing size; returns
 * the stop. `host` clips `inner` from the start, so a held size never shows outside it.
 * `data-resizing` on `host` says the frame is held.
 */
export function attachSettledSize(host: HTMLElement, inner: HTMLElement): () => void {
  if (typeof ResizeObserver === 'undefined') return () => {};
  const overflow = host.style.overflow;
  host.style.overflow = 'clip';
  let lastChange = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The writes wait a frame, never inside the observer's delivery (frame-later.ts).
  const follow = frameLater(() => {
    inner.style.width = `${host.clientWidth}px`;
    inner.style.height = `${host.clientHeight}px`;
    delete host.dataset.resizing;
  });
  const hold = frameLater(() => { if (timer !== undefined) host.dataset.resizing = 'true'; });
  const settled = () => { timer = undefined; follow(); };
  const ro = new ResizeObserver(() => {
    const now = performance.now();
    const quiet = now - lastChange >= SETTLE_MS;
    lastChange = now;
    // A box shown again after it was hidden (size 0) is followed at once, never left blank.
    const hidden = inner.offsetWidth === 0 || inner.offsetHeight === 0 || host.clientWidth === 0 || host.clientHeight === 0;
    if ((quiet && timer === undefined) || hidden) {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      follow();
      return;
    }
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(settled, SETTLE_MS);
    hold();
  });
  ro.observe(host);
  return () => {
    ro.disconnect();
    if (timer !== undefined) clearTimeout(timer);
    follow.cancel();
    hold.cancel();
    host.style.overflow = overflow;
  };
}

export function useSettledEditorSize(box: RefObject<HTMLElement | null>, frame: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const host = box.current;
    const inner = frame.current;
    if (!host || !inner) return undefined;
    return attachSettledSize(host, inner);
  }, [box, frame]);
}
