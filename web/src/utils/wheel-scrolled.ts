/**
 * The scroll boxes the reader moved with a wheel or a trackpad, for the passes that must not take
 * such a box down and for the scroller census (scroller-census.ts).
 *
 * Why: in the macOS app's WebKit, the first wheel event that scrolls a box gives its scrolling-tree
 * node a scroll-end timer whose callback holds the node. When the box stops being a scroll box (the
 * page removes it, hides it with `display: none` or `visibility: hidden`, or its content stops
 * overflowing), WebKit only stops that timer, so node and timer keep each other alive with the box's
 * layers and tiles until the app quits (WebKit ScrollingEffectsController::scheduleScrollendTimer,
 * ThreadedScrollingTreeScrollingNodeDelegate::createTimer; later WebKit hands the timer over to be
 * destroyed, ScrollingEffectsController::stopAllTimers). A box nobody scrolled by hand has no timer
 * and goes cleanly. So what matters is which boxes were scrolled by hand, and that those stay.
 *
 * A scroll counts as the reader's when a wheel event aimed inside the box came within WHEEL_MS
 * before it (a scroll the page wrote itself has none). One passive capture listener for each of
 * `wheel` and `scroll` on the window, installed by the first caller.
 *
 * Pure DOM, no React: tests/web/wheel-scrolled.test.ts.
 */

/** A scroll this soon after a wheel event aimed inside its box is the wheel's. */
export const WHEEL_MS = 400;

type Listener = (box: Element) => void;

const wheeled = new WeakSet<Element>();
/** Every element with a box the reader scrolled inside it (the box itself included). */
const holding = new WeakSet<Element>();
const listeners = new Set<Listener>();
let installedOn: Window | null = null;
let lastWheelAt = -Infinity;
let lastWheelTarget: Node | null = null;

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

function onWheel(event: Event): void {
  lastWheelAt = now();
  lastWheelTarget = event.target instanceof Node ? event.target : null;
}

function onScroll(event: Event): void {
  const box = event.target;
  // The page's own scroll (the document) is the root scroller: WebKit never removes it.
  if (!(box instanceof Element) || box === box.ownerDocument?.scrollingElement) return;
  if (now() - lastWheelAt > WHEEL_MS || !lastWheelTarget || !box.contains(lastWheelTarget)) return;
  if (!wheeled.has(box)) {
    wheeled.add(box);
    for (let n: Element | null = box; n && !holding.has(n); n = n.parentElement) holding.add(n);
  }
  if (listeners.size === 0) return;
  for (const l of listeners) {
    try { l(box); } catch { /* a listener never breaks the scroll */ }
  }
}

/** Start watching (idempotent). Returns nothing to undo: the listeners are passive and tiny. */
export function watchWheelScrolls(win: Window | undefined = typeof window === 'undefined' ? undefined : window): void {
  if (!win || installedOn === win || typeof win.addEventListener !== 'function') return;
  installedOn = win;
  win.addEventListener('wheel', onWheel, { capture: true, passive: true });
  win.addEventListener('scroll', onScroll, { capture: true, passive: true });
}

/** Hear every scroll of a box by the reader's wheel (each scroll event of it). Returns the remover. */
export function onWheelScrolled(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The reader scrolled this box with a wheel or a trackpad. */
export function wasWheelScrolled(box: Element): boolean {
  return wheeled.has(box);
}

/**
 * This element is, or holds, a box the reader scrolled by wheel. Marked when the scroll happens, so
 * an element whose scrolled box was since replaced still reads true: it errs on keeping.
 */
export function holdsWheelScrolled(el: Element): boolean {
  return holding.has(el);
}

/** Tests: forget the window and the last wheel (the marks are weak and go with their elements). */
export function resetWheelScrollsForTest(): void {
  if (installedOn) {
    installedOn.removeEventListener('wheel', onWheel, { capture: true });
    installedOn.removeEventListener('scroll', onScroll, { capture: true });
  }
  installedOn = null;
  lastWheelAt = -Infinity;
  lastWheelTarget = null;
  listeners.clear();
}
