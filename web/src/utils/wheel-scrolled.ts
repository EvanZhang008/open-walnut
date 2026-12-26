/**
 * The scroll boxes the reader moved with a wheel or a trackpad, for the passes that must not take
 * such a box down and for the scroller census (scroller-census.ts).
 *
 * Why: in the macOS app's WebKit, the first stateless wheel event (no gesture phase: a mouse
 * wheel, not a trackpad swipe) that scrolls a box gives its scrolling-tree node a scroll-end timer
 * whose callback holds the node. When the box stops being a scroll box (the page removes it, hides
 * it with `display: none` or `visibility: hidden`, or its content stops overflowing), the shipped
 * WebKit only stops that timer, so node and timer keep each other alive with the box's layers and
 * tiles until the app quits (WebKit ScrollingEffectsController::scheduleScrollendTimer,
 * ThreadedScrollingTreeScrollingNodeDelegate::createTimer; newer WebKit hands the timer over to be
 * destroyed in ScrollingEffectsController::stopAllTimers). A box nobody scrolled by hand has no
 * timer and goes cleanly.
 *
 * A page cannot see a wheel event's gesture phase, so every wheel counts here (a trackpad's too): a
 * pass that keeps such a box errs on keeping. Each event also says whether it looks like a mouse
 * wheel's (`wheelDeltaY` a whole number of 120-steps, as WebKit gives a wheel's notches), for the
 * census to report apart; that guess is to be checked against the Mac app's own count.
 *
 * A scroll counts as the reader's when a wheel event aimed inside the box came within WHEEL_MS
 * before it (a scroll the page wrote itself has none). One passive capture listener for each of
 * `wheel` and `scroll` on the window, installed by the first caller.
 *
 * Pure DOM, no React: tests/web/scroller-census.test.ts.
 */

/** A scroll this soon after a wheel event aimed inside its box is the wheel's. */
export const WHEEL_MS = 400;

/** A box scrolled, and whether the wheel looked like a mouse wheel's (stateless) rather than a trackpad's. */
type Listener = (box: Element, discrete: boolean) => void;

const wheeled = new WeakSet<Element>();
/** The boxes scrolled by wheel, live: a box is in it once, a dead one is dropped as it is read. */
let live: WeakRef<Element>[] = [];
let listed = new WeakSet<Element>();
const listeners = new Set<Listener>();
let installedOn: Window | null = null;
let lastWheelAt = -Infinity;
/** Weakly: the box he scrolled last may be gone from the page. */
let lastWheelTarget: WeakRef<Node> | null = null;
let lastWheelDiscrete = false;

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** A mouse wheel's notch in WebKit: `wheelDeltaY` (or X) a whole, non-zero number of 120s. */
export function looksDiscrete(event: { wheelDeltaY?: number; wheelDeltaX?: number }): boolean {
  const d = event.wheelDeltaY || event.wheelDeltaX || 0;
  return d !== 0 && Number.isInteger(d / 120);
}

function onWheel(event: Event): void {
  lastWheelAt = now();
  const t = event.target as Node | null;
  if (!t || typeof t.nodeType !== 'number') lastWheelTarget = null;
  else if (lastWheelTarget?.deref() !== t) lastWheelTarget = new WeakRef(t);
  lastWheelDiscrete = looksDiscrete(event as unknown as { wheelDeltaY?: number; wheelDeltaX?: number });
}

function onScroll(event: Event): void {
  const box = event.target as Element | null;
  // The page's own scroll (the document) is the root scroller: WebKit never removes it.
  if (!box || box.nodeType !== 1 || box === box.ownerDocument?.scrollingElement) return;
  const wheel = now() - lastWheelAt > WHEEL_MS ? undefined : lastWheelTarget?.deref();
  if (!wheel || !box.contains(wheel)) return;
  wheeled.add(box);
  if (!listed.has(box) && typeof WeakRef !== 'undefined') { listed.add(box); live.push(new WeakRef(box)); }
  if (listeners.size === 0) return;
  for (const l of listeners) {
    try { l(box, lastWheelDiscrete); } catch { /* a listener never breaks the scroll */ }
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
 * This element is, or holds now, a box the reader scrolled by wheel, read from where the boxes are
 * now (a box moved into another row counts for that row). A box out of the page is skipped; one
 * the page let go of for good is dropped.
 */
export function holdsWheelScrolled(el: Element): boolean {
  let dead = 0;
  for (const ref of live) {
    const box = ref.deref();
    if (!box) { dead++; continue; }
    if (box.isConnected && el.contains(box)) return true;
  }
  // Dropped in one go once a quarter of the list is gone, not on every read.
  if (dead > 0 && dead * 4 >= live.length) live = live.filter((ref) => ref.deref() !== undefined);
  return false;
}

/** Tests: forget the window, the boxes and the last wheel. */
export function resetWheelScrollsForTest(): void {
  if (installedOn) {
    installedOn.removeEventListener('wheel', onWheel, { capture: true });
    installedOn.removeEventListener('scroll', onScroll, { capture: true });
  }
  installedOn = null;
  lastWheelAt = -Infinity;
  lastWheelTarget = null;
  lastWheelDiscrete = false;
  live = [];
  listed = new WeakSet();
  listeners.clear();
}
