/**
 * A write a ResizeObserver callback asks for, run on the next frame instead of inside the callback.
 *
 * A callback that changes the size of a box outside the ones it was told about (a CSS variable on
 * a parent, a class a sibling's rule keys on, a property on <html>) makes the browser re-check the
 * page inside the same delivery, and WebKit then raises "ResizeObserver loop completed with
 * undelivered notifications" (2026-11-23: 43 in a day in the Mac app from one composer;
 * 2026-12-01: three more as Home folded away for an app page). The first measure is not this one's:
 * it runs in the effect that sets the observer up, or after that frame's layout for one drawn again
 * from what it kept (after-layout.ts); only the observer's own calls wait a frame, and several in
 * one frame run once. tests/web/resize-observer-writes-ratchet.test.ts keeps every
 * callback that writes layout on this (or its own requestAnimationFrame).
 */
export interface FrameLater {
  (): void;
  /** Drops a write still waiting, for an effect's cleanup. */
  cancel(): void;
}

export function frameLater(write: () => void): FrameLater {
  let frame = 0;
  const later = (() => {
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; write(); });
  }) as FrameLater;
  later.cancel = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  };
  return later;
}
