/**
 * Frame callbacks the page asked for that have not run yet, for the page vitals line.
 *
 * A hidden or covered WKWebView draws no frame and keeps every requestAnimationFrame callback, with
 * all it closes over, until the window shows again; WebKit has no requestIdleCallback, so "when
 * idle" code waits for a frame too. Code that asks for a frame per tick or per push grows the page
 * for as long as the window stays hidden (2026-11-30: auto-animate's poll, 6 to 100 callbacks in
 * three minutes; tests/e2e/browser/hidden-page-frame-callbacks.spec.ts). This counts the waiting
 * callbacks on the real page, and names who asked for them by a one-in-32 stack sample while hidden.
 */

let waiting = 0;
let asked = 0;
let installed = false;
const pending = new Set<number>();
const sources = new Map<string, number>();
const SAMPLE_EVERY = 32;
const MAX_SOURCES = 40;

/**
 * Who called requestAnimationFrame, from a stack taken in the wrapper itself: the frame after the
 * wrapper's. By position, not by file name, since a built bundle names neither file. V8 starts the
 * stack with an "Error" line, JavaScriptCore (the Mac app) does not.
 */
export function askerOf(stack: string): string {
  const frames = stack.split('\n').map((l) => l.trim()).filter((l) => l && !/^Error\b/.test(l));
  const from = frames[1] ?? '?';
  return from.replace(/^at\s+/, '').replace(/\?[^:)]*/, '').slice(-120);
}

/** Count frame callbacks from now on (idempotent). */
export function installFrameCensus(win: Window = window): void {
  if (installed || typeof win.requestAnimationFrame !== 'function') return;
  installed = true;
  const request = win.requestAnimationFrame.bind(win);
  const cancel = win.cancelAnimationFrame.bind(win);
  win.requestAnimationFrame = (cb: FrameRequestCallback): number => {
    asked++;
    if (win.document?.visibilityState === 'hidden' && asked % SAMPLE_EVERY === 0) {
      const at = askerOf(new Error().stack ?? '');
      if (sources.has(at) || sources.size < MAX_SOURCES) sources.set(at, (sources.get(at) ?? 0) + 1);
    }
    const id = request((t) => {
      if (pending.delete(id)) waiting--;
      cb(t);
    });
    pending.add(id);
    waiting++;
    return id;
  };
  win.cancelAnimationFrame = (id: number): void => {
    if (pending.delete(id)) waiting--;
    cancel(id);
  };
}

export interface FrameCensus {
  /** Frame callbacks asked for and not run or cancelled yet. */
  framesWaiting: number;
  /** Who asked most while hidden (a stack sample of one call in 32), when any did. */
  topFrameAskers: string;
}

export function readFrameCensus(): FrameCensus {
  const top = [...sources].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([s, n]) => `${s}=${n * SAMPLE_EVERY}`).join(' | ');
  return { framesWaiting: waiting, topFrameAskers: top };
}
