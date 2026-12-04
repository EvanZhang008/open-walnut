/**
 * A canvas the drawing editor took off the page lets go of its pixels at once.
 *
 * The editor mounts a canvas the size of its whole box for each shape being drawn (its "new
 * element" canvas: about 13 megapixels, 50 MB, in the Mac app's window) and drops it when the
 * stroke ends. A dropped canvas keeps its pixels until garbage collection, and WebKit keeps them
 * meanwhile in a surface charged to the page's graphics memory (2026-12-04: 15 minutes of pen
 * strokes took the Mac app's page graphics from 703 to 1921 MB). A canvas made zero by zero
 * frees them now. Closing the editor frees its own canvases the same way.
 *
 * Only a canvas still off the page a moment later is emptied: a canvas moved within the editor
 * shows as removed and added in one batch, and stays.
 */
import { useEffect, type RefObject } from 'react';

/** How long a removed canvas may stay off the page before its pixels go, in ms. */
export const RELEASE_AFTER_MS = 500;

/** Frees a canvas that is no longer on the page. */
export function releaseCanvas(canvas: HTMLCanvasElement): boolean {
  if (canvas.isConnected || (canvas.width === 0 && canvas.height === 0)) return false;
  canvas.width = 0;
  canvas.height = 0;
  return true;
}

function canvasesIn(node: Node): HTMLCanvasElement[] {
  if (node instanceof HTMLCanvasElement) return [node];
  return node instanceof Element ? Array.from(node.querySelectorAll('canvas')) : [];
}

/** Watches the editor's box: every canvas taken out of it, and every one left when it closes. */
export function useReleaseDroppedCanvases(box: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = box.current;
    if (!el || typeof MutationObserver === 'undefined') return undefined;
    const pending = new Set<HTMLCanvasElement>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const releasePending = () => {
      timer = undefined;
      for (const canvas of pending) releaseCanvas(canvas);
      pending.clear();
    };
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.removedNodes) for (const canvas of canvasesIn(node)) pending.add(canvas);
      }
      if (pending.size && timer === undefined) timer = setTimeout(releasePending, RELEASE_AFTER_MS);
    });
    observer.observe(el, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      if (timer !== undefined) clearTimeout(timer);
      // The editor closed: its box is off the page by now, or will be once React is done.
      const left = [...pending, ...canvasesIn(el)];
      setTimeout(() => { for (const canvas of left) releaseCanvas(canvas); }, 0);
    };
  }, [box]);
}
