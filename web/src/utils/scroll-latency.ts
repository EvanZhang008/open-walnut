/**
 * Every scroll by the reader's wheel or trackpad, measured (the `scroll` speed budget,
 * src/core/usage-watch/client-budgets.ts): the longest time between two of its frames, how many
 * were over the budget, how many there were, and how long it went on.
 *
 * Why: a scroll that stutters had no number in real use, so no change could be shown to help it.
 * The number is the main thread's: what the page held up during a scroll. A frame the engine
 * dropped with the main thread free is not in it.
 *
 * One scroll runs from the wheel that began it, at that event's own time (a page busy when the
 * wheel turned is part of it), to its box's last scroll event with none after it for QUIET_MS.
 * While it runs a frame callback times each frame against the one before, the same in WebKit (the
 * Mac app) and Chromium. The browser sends a frame's scroll events before its frame callbacks, so:
 *   - the frame after a scroll event always counts: it ends once that scroll is drawn;
 *   - frames after that count only if the scroll went on. What the page does once it is still is no
 *     stutter of the scroll.
 * The end is read in a frame, never by a timer: a timer due during a long frame would end the
 * scroll there and lose that frame. The quiet then stands for one frame more, since the scroll
 * events a long frame held back may come with the next one.
 *
 * A wheel that scrolls nothing (a list at its end) is no scroll: its frame callbacks stop after
 * START_FRAMES frames and nothing is recorded.
 *
 * Only the reader's scrolls: a scroll event counts when its box holds what the last wheel was aimed
 * at, and that wheel came within WHEEL_MS or at most WHEEL_FRAMES frames ago (a page held for longer
 * than WHEEL_MS draws none meanwhile). A page scrolls its own boxes too: a chat following a
 * streamed answer writes its scroll every frame for minutes, which would be one endless scroll
 * timing the stream. A finger, a key and a dragged scrollbar are not measured.
 *
 * A wheel aimed outside the scrolling box ends that scroll and starts the next. One that passes from
 * an inner box to the box around it stays one scroll, under the inner box's name.
 *
 * Cost: at rest two passive listeners, no frame callback, timer or observer. A scroll adds one frame
 * callback of a few comparisons that reads no layout. Only numbers and the box's fixed name leave
 * here (ScrollSample): no element, text or id.
 *
 * Dropped: a scroll the page was hidden during (a hidden page draws no frames), and one with a gap
 * over the clicks' CAP_MS (a sleeping machine, a modal alert).
 */
import { CLIENT_BUDGETS, type ScrollBox, type ScrollSample } from '../../../src/core/usage-watch/client-budgets';
import { CAP_MS } from './click-latency';
import { clientBudgets } from './client-budgets';
import { inputPressedAt } from './input-time';
import { WHEEL_MS } from './wheel-scrolled';

/** A scroll is over once this long passes with no scroll event. */
export const QUIET_MS = 150;
/** A wheel whose scroll has not begun after this many frames scrolled nothing. */
export const START_FRAMES = 6;
/** A scroll event this few frames after the wheel is the wheel's, however long the frames took. */
export const WHEEL_FRAMES = 2;

/**
 * What tells the boxes apart: the nearest of these at or around the box that scrolled (a code block
 * scrolled inside a chat is the chat's). The box that scrolls is often around the list it is named
 * for: tests/web/scroll-boxes.ts holds every main box of the app beside its kind.
 */
export const BOX_CLASSES: Record<Exclude<ScrollBox, 'other'>, readonly string[]> = {
  threads: ['session-threads-body', 'threads-only-view', 'threads-search-layer', 'org-rail-threads', 'top-thread-list', 'top-row-float'],
  chat: ['session-history', 'chat-panel', 'thread-card-body', 'topic-messages'],
  notes: ['notes-editor-content', 'notes-editor-pane', 'notes-tree-pane', 'notes-popup-body', 'global-notes-body'],
  tasks: ['home-navigation-scroll', 'home-board-column-body', 'board-kanban', 'org-task-sections', 'tp-table-scroll', 'tp-rail-scroll', 'ext-tasks-lists'],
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
  /** A wheel aimed at `target`, turned at `at` (the event's own time). */
  onWheel(target: Node, at: number): void;
  /** A scroll event of `box`, whoever moved it. */
  onScroll(box: Element): void;
}

interface Running {
  wheel(target: Node): void;
  scrolled(box: Element): void;
  /** The wheel is aimed outside the box this scroll moves. */
  left(target: Node): boolean;
  finish(): void;
}

const none = () => ({ longest: 0, longFrames: 0, frames: 0 });

export function createScrollLatency(deps: ScrollLatencyDeps): ScrollLatency {
  /** The scroll being timed; null when the page is still. */
  let running: Running | null = null;

  const begin = (aimed: Node, first: number) => {
    let target = aimed;
    let wheelAt = deps.now();
    let framesSinceWheel = 0;
    /** The box that scrolls; null until its first scroll event. */
    let box: Element | null = null;
    let last = first;
    let prev = first;
    let started = 0;
    const counted = none();
    /** Frames since the last one that counted: they count once the scroll goes on. */
    let waiting = none();
    /** A scroll event came since the frame before; it came in the frame before. */
    let fresh = false;
    let drawing = false;
    /** The quiet had passed at the frame before. */
    let due = false;
    let cancel = () => {};
    const stop = () => { cancel(); unwatch(); running = null; };
    const unwatch = deps.onHidden(stop);
    const finish = () => {
      stop();
      if (box && counted.frames) deps.record({ box: scrollBoxOf(box), ...counted, ms: last - first });
    };
    const frame = () => {
      const at = deps.now();
      const gap = at - prev;
      prev = at;
      framesSinceWheel++;
      if (gap > CAP_MS || (!box && ++started >= START_FRAMES)) { stop(); return; }
      waiting.frames++;
      if (gap > CLIENT_BUDGETS.scroll) waiting.longFrames++;
      if (gap > waiting.longest) waiting.longest = gap;
      if (fresh || drawing) {
        counted.frames += waiting.frames;
        counted.longFrames += waiting.longFrames;
        counted.longest = Math.max(counted.longest, waiting.longest);
        waiting = none();
      }
      if (due && !fresh) { finish(); return; }
      due = !!box && !fresh && at - last >= QUIET_MS;
      drawing = fresh;
      fresh = false;
      cancel = deps.raf(frame);
    };
    running = {
      wheel(to) { target = to; wheelAt = deps.now(); framesSinceWheel = 0; },
      scrolled(el) {
        const at = deps.now();
        if (!el.contains(target) || (at - wheelAt > WHEEL_MS && framesSinceWheel > WHEEL_FRAMES)) return;
        box ??= el;
        last = at;
        fresh = true;
      },
      left: (to) => !!box && !box.contains(to),
      finish,
    };
    cancel = deps.raf(frame);
  };

  return {
    onWheel(target, at) {
      if (deps.hidden()) return;
      if (running?.left(target)) running.finish();
      if (running) running.wheel(target);
      else begin(target, at);
    },
    onScroll(box) { running?.scrolled(box); },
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
  const on = { capture: true, passive: true };
  window.addEventListener('wheel', (e) => { if (e.target) s.onWheel(e.target as Node, inputPressedAt(e)); }, on);
  // The document's own scroll (target: the document) is no box of the app's.
  window.addEventListener('scroll', (e) => { if ((e.target as Node | null)?.nodeType === 1) s.onScroll(e.target as Element); }, on);
}
