/**
 * Every scroll by the reader's wheel or trackpad, measured (the `scroll` speed budget,
 * src/core/usage-watch/client-budgets.ts): the longest time between two of its frames, how many
 * were over the budget, how many there were, and how long it went on.
 *
 * Why: a scroll that stutters had no number in real use, so no change could be shown to help it.
 *
 * One scroll runs from its box's first scroll event to the last one with none after it for QUIET_MS.
 * While it runs a frame callback times each frame against the one before, the same in WebKit (the
 * Mac app) and Chromium. The browser sends a frame's scroll events before its frame callbacks, so:
 *   - the first frame is timed from the first scroll event: the page's own scroll handlers;
 *   - the frame after a scroll event always counts: it ends once that scroll is drawn;
 *   - frames after that count only if the scroll went on. What the page does once it is still is no
 *     stutter of the scroll.
 * The end is read in a frame, never by a timer: a timer due during a long frame would end the
 * scroll there and lose that frame. The quiet then stands for one frame more, since the scroll
 * events a long frame held back may come with the next one.
 *
 * Only the reader's scrolls (wheel-scrolled.ts: a wheel aimed inside the box just before). A page
 * scrolls its own boxes too: a chat following a streamed answer writes its scroll every frame for
 * minutes, which would be one endless scroll timing the stream. A finger, a key and a dragged
 * scrollbar are not measured.
 *
 * Cost: at rest only wheel-scrolled.ts's passive listeners, no frame callback, timer or observer.
 * A scroll adds one frame callback of a few comparisons that reads no layout. Only numbers and the
 * box's fixed name leave here (ScrollSample): no element, text or id.
 *
 * A scroll the page was hidden during is dropped: a hidden page draws no frames.
 */
import { CLIENT_BUDGETS, type ScrollBox, type ScrollSample } from '../../../src/core/usage-watch/client-budgets';
import { clientBudgets } from './client-budgets';
import { onWheelScrolled, watchWheelScrolls } from './wheel-scrolled';

/** A scroll is over once this long passes with no scroll event. */
export const QUIET_MS = 150;

/**
 * What tells the boxes apart: the nearest of these at or around the box that scrolled (a code block
 * scrolled inside a chat is the chat's).
 */
export const BOX_CLASSES: Record<Exclude<ScrollBox, 'other'>, readonly string[]> = {
  threads: ['session-threads-body', 'threads-only-view', 'threads-search-layer', 'top-thread-list'],
  chat: ['session-history'],
  notes: ['notes-editor-content', 'notes-tree-body', 'notes-popup-body', 'global-notes-body'],
  tasks: ['todo-panel-list'],
};
const KINDS = Object.entries(BOX_CLASSES) as Array<[Exclude<ScrollBox, 'other'>, readonly string[]]>;
const ANY_BOX = KINDS.flatMap(([, classes]) => classes.map((c) => `.${c}`)).join(',');

export function scrollBoxOf(el: Element): ScrollBox {
  const at = el.closest(ANY_BOX);
  if (!at) return 'other';
  return KINDS.find(([, classes]) => classes.some((c) => at.classList.contains(c)))?.[0] ?? 'other';
}

export interface ScrollLatencyDeps {
  now: () => number;
  /** Asks for the next frame; returns what takes the request back. */
  raf: (cb: () => void) => () => void;
  hidden: () => boolean;
  /** Runs `then` when the page hides, until the returned stop. */
  onHidden: (then: () => void) => () => void;
  record: (sample: ScrollSample) => void;
}

export interface ScrollLatency {
  /** A scroll event of a box the reader moved. */
  onScroll(box: Element): void;
}

export function createScrollLatency(deps: ScrollLatencyDeps): ScrollLatency {
  /** The scroll being timed; null when the page is still. */
  let running: { scrolled(): void } | null = null;

  const begin = (el: Element) => {
    const box = scrollBoxOf(el);
    const first = deps.now();
    let last = first;
    let prev = first;
    let longest = 0;
    let longFrames = 0;
    let frames = 0;
    /** Frames since the last one that counted: they count once the scroll goes on. */
    let waiting = { longest: 0, longFrames: 0, frames: 0 };
    /** A scroll event came since the frame before; it came in the frame before. */
    let fresh = true;
    let drawing = false;
    /** The quiet had passed at the frame before. */
    let due = false;
    let cancel = () => {};
    const stop = () => { cancel(); unwatch(); running = null; };
    const unwatch = deps.onHidden(stop);
    const frame = () => {
      const at = deps.now();
      const gap = at - prev;
      prev = at;
      waiting.frames++;
      if (gap > CLIENT_BUDGETS.scroll) waiting.longFrames++;
      if (gap > waiting.longest) waiting.longest = gap;
      if (fresh || drawing) {
        frames += waiting.frames;
        longFrames += waiting.longFrames;
        longest = Math.max(longest, waiting.longest);
        waiting = { longest: 0, longFrames: 0, frames: 0 };
      }
      const over = due && !fresh;
      due = !fresh && at - last >= QUIET_MS;
      drawing = fresh;
      fresh = false;
      if (!over) { cancel = deps.raf(frame); return; }
      stop();
      deps.record({ box, longest, longFrames, frames, ms: last - first });
    };
    running = { scrolled() { last = deps.now(); fresh = true; } };
    cancel = deps.raf(frame);
  };

  return {
    onScroll(box) {
      if (running) running.scrolled();
      else if (!deps.hidden()) begin(box);
    },
  };
}

let installed = false;

/** Once, at boot (main.tsx): every scroll by the reader's wheel from now on. */
export function initScrollLatency(): void {
  if (installed || typeof document === 'undefined') return;
  installed = true;
  const s = createScrollLatency({
    now: () => performance.now(),
    raf: (cb) => { const id = requestAnimationFrame(() => cb()); return () => cancelAnimationFrame(id); },
    hidden: () => document.visibilityState === 'hidden',
    onHidden: (then) => {
      const hide = () => { if (document.visibilityState === 'hidden') then(); };
      document.addEventListener('visibilitychange', hide);
      return () => document.removeEventListener('visibilitychange', hide);
    },
    record: (sample) => clientBudgets().recordScroll(sample),
  });
  watchWheelScrolls();
  onWheelScrolled((box) => s.onScroll(box));
}
