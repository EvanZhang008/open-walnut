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
