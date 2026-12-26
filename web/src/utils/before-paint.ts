/**
 * What a commit has to read of the page's boxes before it is seen, run at the start of the next
 * frame instead of inside the commit.
 *
 * A read in a layout effect lays out the whole change there and then, in the task of the click that
 * made it, on top of the commit's own work: a question page's push spent a fifth of its task so
 * (C38). A frame's callbacks run before its layout and its paint, so what is read, scrolled or
 * drawn here is in the first picture of the change all the same: nothing is seen half drawn. The
 * page is laid out once, by the first read, for every ask of the frame.
 *
 * State set by an ask is drawn at once (flushSync), and an ask made by that drawing runs inside it.
 * For a box that already holds a value it only confirms, after-layout.ts costs less. In a hidden
 * page, which gets no frames, and without frames at all, an ask runs right away.
 */
import { flushSync } from 'react-dom';
import { log } from '@/utils/log';

let due: Array<{ run: () => void }> = [];
let frame = 0;
let running = false;

/** Runs what waits now: for code about to read what an ask was to place. */
export function runBeforePaint(): void {
  if (running) return;
  cancelAnimationFrame(frame);
  frame = 0;
  if (due.length === 0) return;
  const asks = due;
  due = [];
  running = true;
  try {
    flushSync(() => {
      for (const { run } of asks) {
        try { run(); } catch (err) { log.warn('before-paint', 'a read before the paint threw', { error: String(err) }); }
      }
    });
  } finally {
    running = false;
  }
}

/** Run `run` before the next paint; the returned function takes it back. */
export function beforePaint(run: () => void): () => void {
  if (running || typeof requestAnimationFrame !== 'function' || document.visibilityState === 'hidden') {
    run();
    return () => {};
  }
  const ask = { run };
  due.push(ask);
  frame ||= requestAnimationFrame(runBeforePaint);
  return () => { due = due.filter((a) => a !== ask); };
}
