/**
 * Resolves in a task after the next frame is painted: work that can wait one frame (a heavy redraw,
 * a send that re-renders the chat) goes there, so what the person just did shows first.
 */
export function afterPaint(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame !== 'function') { setTimeout(resolve, 0); return; }
    requestAnimationFrame(() => setTimeout(resolve, 0));
  });
}

/** `fn` once the frame being drawn has painted (a timer from the next frame), else after 250 ms: a
 *  page in a background tab draws no frame, and what waits for one still comes. */
export function afterPaintOrSoon(fn: () => void): void {
  let done = false;
  const once = () => { if (!done) { done = true; fn(); } };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { setTimeout(once, 0); });
  setTimeout(once, 250);
}
