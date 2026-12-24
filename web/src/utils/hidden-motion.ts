/**
 * No animation without end runs where nobody can see it.
 *
 * Home stays mounted while another page shows (App.tsx, utils/home-away.ts), and its task panel
 * stays mounted while collapsed (width 0, opacity 0). An animation of infinite iterations in either
 * still asks the engine for every frame: on a copy of the user's data in WebKit, seven Working
 * glyphs breathing in the collapsed task panel held the page to 3 to 21 frames in 4 s, against about
 * 240 with them stopped, while the main thread sat free (2026-12-13).
 *
 * So a box that hides holds the motion inside it: each element in it that carries a running endless
 * animation is marked (HELD_ATTR), and one on which an endless animation starts while the box is
 * hidden (a task that begins to work) is marked as it starts. styles/held-motion.css pauses every
 * animation of a marked element, and of its ::before and ::after. When the box shows again the mark
 * comes off and the animation plays on from where it stopped, unless another hidden box still holds
 * the element (the task panel inside Home behind /org).
 *
 * Held by the style, never by an animation's own pause and play. An animation that script paused or
 * played is no longer the style's to end (2026-12-18, read in Chromium on four working chats): a
 * chat that stopped after Home had been away kept its glyph's animation, running, on a button whose
 * class asked for none, and when it worked again the button carried two. An animation the style
 * paused ends with its rule, and one that starts on a marked element starts paused.
 * A mark is an attribute on the few elements that animate, each a restyle of that element alone; no
 * rule sits under Home's away class, which would restyle what it names inside Home on every page
 * switch (home-away-kept-scrollers.test.ts allows none).
 * It is also a change the page's observers see, at every hide and every show, and it moves no box
 * and changes no word: an observer that watches every attribute leaves it out (isMotionMark,
 * exceptMotionMarks; the list's scroll keeper would otherwise read the layout again in its next
 * commit, tests/web/scroll-anchor-quiet-commit.test.ts).
 * What the mark also does: a marked element's animations that have an end stand still with its
 * endless one, and play on when the mark comes off.
 * Only CSS animations send the start event a hold catches, and only they follow the style; the app
 * starts no endless one from script.
 *
 * Out of view, the same (watchMotionInView). A chat's rows are drawn whole whether he sees them or not
 * (globals.css .session-msg says why they have no content-visibility), so a Working dot scrolled out of
 * its chat breathed on. Chromium gives an animation nobody can see no compositor layer: it ran on the
 * main thread, and with some of them on the page every frame built the page's list of layers again, so
 * a page with many, most of them out of view, kept the main thread at work at rest. An
 * IntersectionObserver says of each element that carries an endless animation whether it is in view,
 * and it is marked while it is not; its mark says so (OUT_OF_VIEW).
 * The observer works out the place of all it watches at every frame, and these animations draw frames
 * without end, so it watches only what is held: that it comes in may not be missed. One in view is
 * told of once and let be, and asked about again when a place may have changed (askRunningSoon). One
 * that left with none of those signs runs on until the next, which costs work and stops nothing.
 * What he can see does not stand still: the observer's view reaches past the edge (VIEW_MARGIN_PX), so
 * the mark is off before the element comes in, and a scroll that jumps further than that takes the
 * marks off itself (onScroll), before the frame is drawn when the scroll was made before that frame.
 * A place that changes by more than the margin with no such event (a scroll set inside a frame's
 * callbacks, a layout change) can show an element still for a frame or two, until the observer tells.
 * Guards: tests/e2e/browser/hidden-animations.spec.ts, tests/web/hidden-motion.test.ts.
 */
import '@/styles/held-motion.css';

/** The mark on an element whose animations are held (styles/held-motion.css pauses them). */
export const HELD_ATTR = 'data-motion-held';
/** The mark's value on an element held because it is out of view; empty on one held in a hidden box. */
export const OUT_OF_VIEW = 'view';

/** Whether a mutation record is the mark going on an element or coming off it: nothing an observer measures or reads changed. */
export function isMotionMark(r: MutationRecord): boolean {
  return r.type === 'attributes' && r.attributeName === HELD_ATTR;
}

/** `fn` as an observer's callback that is not called for marks alone (an observer of every attribute). */
export function exceptMotionMarks(fn: (records: MutationRecord[]) => void): MutationCallback {
  return (records) => { if (!records.every(isMotionMark)) fn(records); };
}

/** Each hidden box, with how many holds it has (a box shows only when its last hold lets go). */
const hiddenBoxes = new Map<Element, number>();
/** The elements that carry the mark, each with the mark's value. */
const held = new Map<Element, string>();
/** Of the elements the view's observer watches, the ones it holds. */
const outOfView = new Set<Element>();

function endless(a: Animation): boolean {
  return a.effect?.getComputedTiming().iterations === Infinity;
}

function targetOf(a: Animation): Element | null {
  return (a.effect as KeyframeEffect | null)?.target ?? null;
}

function insideHidden(el: Element): boolean {
  for (const box of hiddenBoxes.keys()) if (box.contains(el)) return true;
  return false;
}

/** Puts the mark on `el` or takes it off, by whether a hidden box or the view holds it now. */
function settle(el: Element): void {
  const why = insideHidden(el) ? '' : outOfView.has(el) ? OUT_OF_VIEW : null;
  if (why === null) {
    if (held.delete(el)) el.removeAttribute(HELD_ATTR);
  } else if (held.get(el) !== why) {
    held.set(el, why);
    el.setAttribute(HELD_ATTR, why);
  }
}

/** Whether `el`, or its ::before or ::after, still carries an endless animation. */
function carriesEndless(el: Element): boolean {
  return el.getAnimations({ subtree: true }).some((a) => targetOf(a) === el && endless(a));
}

function drop(el: Element): void {
  unwatch(el);
  if (held.delete(el)) el.removeAttribute(HELD_ATTR);
}

/** Lets go of the ones that left the page, so a long hide keeps no removed rows alive. */
function prune(): void {
  for (const el of held.keys()) if (!el.isConnected) drop(el);
  for (const el of watched) if (!el.isConnected) drop(el);
}

/** Marks each element in `el`, itself too, that carries a running endless animation, or one the view held already. */
function holdIn(el: Element): void {
  for (const a of el.getAnimations({ subtree: true })) {
    const t = targetOf(a);
    if (t && (a.playState === 'running' || held.has(t)) && endless(a)) settle(t);
  }
}

/** An animation that starts inside a hidden box is held at once. */
function onAnimationStart(e: Event): void {
  const el = e.target as Element | null;
  if (el && typeof el.getAnimations === 'function' && insideHidden(el)) holdIn(el);
}

/**
 * An animation ended with its rule. An element left with no endless one loses its mark, so an
 * animation with an end that starts on it later runs.
 */
function onAnimationGone(e: Event): void {
  prune();
  const el = e.target as Element | null;
  if (el && (held.has(el) || watched.has(el)) && !carriesEndless(el)) drop(el);
}

function listen(on: boolean): void {
  const doc = typeof document !== 'undefined' ? document : null;
  if (!doc) return;
  const fn = on ? doc.addEventListener.bind(doc) : doc.removeEventListener.bind(doc);
  fn('animationstart', onAnimationStart, true);
  if (on || !view) fn('animationcancel', onAnimationGone, true);
}

/** Every marked element that no hidden box holds any more loses its mark: its animations play on. */
function release(): void {
  prune();
  for (const el of [...held.keys()]) settle(el);
  // Where the running ones stand was not taken down while their box was hidden.
  askRunning();
}

/** Holds the endless motion inside `box` until the returned function is called (it shows again). */
export function holdMotion(box: Element): () => void {
  if (typeof box.getAnimations !== 'function') return () => {};
  if (hiddenBoxes.size === 0) listen(true);
  hiddenBoxes.set(box, (hiddenBoxes.get(box) ?? 0) + 1);
  holdIn(box);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const n = (hiddenBoxes.get(box) ?? 1) - 1;
    if (n > 0) { hiddenBoxes.set(box, n); return; }
    hiddenBoxes.delete(box);
    if (hiddenBoxes.size === 0) listen(false);
    release();
  };
}

/**
 * How far past the edge of what he sees an element still counts as in view, px. The observer tells
 * after the frame it looked at, so an element needs two frames' scroll of room to be let go before it
 * shows: half of this a frame, and a scroll that goes further than that in one is onScroll's. Half is
 * 300 px a frame, room for 4,500 px a second even on a page that draws only 15 frames a second.
 */
const VIEW_MARGIN_PX = 600;

let view: IntersectionObserver | null = null;
/** The elements known to carry an endless animation. The view's observer has the held ones of them (outOfView), and any it has still to answer for. */
const watched = new Set<Element>();
/** How long after a sign that places changed the running ones are asked about, ms: a long scroll asks a few times a second, never at each frame. */
const ASK_AGAIN_MS = 200;
let askTimer: ReturnType<typeof setTimeout> | null = null;
/** Elements on which an animation started, read together in the frame's callbacks. */
const started = new Set<Element>();
let startedFrame = 0;
/** Where each scroller last stood. */
const stood = new WeakMap<Element, { top: number; left: number }>();

/** Has the observer say where each running one is now. One that left the page is dropped: it is not watched, so nothing else tells. */
function askRunning(): void {
  prune();
  for (const el of watched) if (!outOfView.has(el)) view?.observe(el);
}

/** The same, soon: once for all the signs that come meanwhile. */
function askRunningSoon(): void {
  if (watched.size > 0) askTimer ??= setTimeout(() => { askTimer = null; askRunning(); }, ASK_AGAIN_MS);
}

/** Has the observer say again where `el` is, though it watches it already: it tells changes only. */
function ask(el: Element): void {
  view?.unobserve(el);
  view?.observe(el);
}

function unwatch(el: Element): void {
  if (!watched.delete(el)) return;
  outOfView.delete(el);
  view?.unobserve(el);
}

function onView(entries: IntersectionObserverEntry[]): void {
  for (const { target: el, isIntersecting } of entries) {
    if (!watched.has(el)) continue;
    if (!el.isConnected) { drop(el); continue; }
    // In a hidden box, out of view says nothing of the element's own place: asked again when the box shows (release).
    if (isIntersecting || insideHidden(el)) {
      outOfView.delete(el);
      view?.unobserve(el);
    } else {
      outOfView.add(el);
      // Watched for as long as it is held, also when an older answer had let it go.
      view?.observe(el);
    }
    settle(el);
  }
}

/**
 * A scroll that went further in one frame than the margin leaves room for (the End key, a jump to a
 * message, a dragged scrollbar): the observer would tell a frame late, so what comes near is let go
 * here. A scroll made before a frame starts has its event in that frame, before the drawing; one set
 * inside the frame's own callbacks has it in the next, and what it brought in stands still for one.
 */
function onScroll(e: Event): void {
  const box = e.target === document ? document.scrollingElement : e.target as Element | null;
  if (!box) return;
  askRunningSoon();
  // Nothing to let go: no place is read, and the next jump counts as one whatever its length.
  if (outOfView.size === 0) { stood.delete(box); return; }
  const now = { top: box.scrollTop, left: box.scrollLeft };
  const was = stood.get(box);
  stood.set(box, now);
  if (was && Math.max(Math.abs(now.top - was.top), Math.abs(now.left - was.left)) < VIEW_MARGIN_PX / 2) return;
  const edge = box.getBoundingClientRect();
  // Every place read before any mark comes off: a mark taken off between two reads has the second compute style again.
  const near = [...outOfView].filter((el) => {
    if (!box.contains(el)) return false;
    const r = el.getBoundingClientRect();
    return r.bottom >= edge.top - VIEW_MARGIN_PX && r.top <= edge.bottom + VIEW_MARGIN_PX && r.right >= edge.left - VIEW_MARGIN_PX && r.left <= edge.right + VIEW_MARGIN_PX;
  });
  for (const el of near) {
    outOfView.delete(el);
    settle(el);
    ask(el);
  }
}

/** Reading the animations reads the style, which this frame computes anyway: once, for all that started in it. */
function takeStarted(): void {
  startedFrame = 0;
  prune();
  for (const el of started) {
    if (!el.isConnected || watched.has(el) || !carriesEndless(el)) continue;
    watched.add(el);
    view?.observe(el);
    // A new one can have moved others.
    askRunningSoon();
  }
  started.clear();
}

function onStartedAnywhere(e: Event): void {
  const el = e.target as Element | null;
  if (!el || typeof el.getAnimations !== 'function') return;
  started.add(el);
  startedFrame ||= requestAnimationFrame(takeStarted);
}

/**
 * Holds every endless animation of the page while it is out of view, from now on. Returns the way to
 * stop. An engine whose observer cannot reach past a scroller's edge (no scrollMargin) would tell only
 * once the element shows, so there nothing is held and all runs as it did.
 */
export function watchMotionInView(): () => void {
  if (view || typeof IntersectionObserver === 'undefined' || !('scrollMargin' in IntersectionObserver.prototype)) return () => {};
  const margin = `${VIEW_MARGIN_PX}px`;
  view = new IntersectionObserver(onView, { rootMargin: margin, scrollMargin: margin } as IntersectionObserverInit);
  document.addEventListener('animationstart', onStartedAnywhere, true);
  document.addEventListener('animationcancel', onAnimationGone, true);
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });
  window.addEventListener('resize', askRunningSoon);
  return () => {
    document.removeEventListener('animationstart', onStartedAnywhere, true);
    if (hiddenBoxes.size === 0) document.removeEventListener('animationcancel', onAnimationGone, true);
    document.removeEventListener('scroll', onScroll, { capture: true });
    window.removeEventListener('resize', askRunningSoon);
    if (askTimer !== null) clearTimeout(askTimer);
    askTimer = null;
    if (startedFrame) cancelAnimationFrame(startedFrame);
    startedFrame = 0;
    started.clear();
    for (const el of [...watched]) { unwatch(el); settle(el); }
    view?.disconnect();
    view = null;
  };
}

/** Whether `el` is held because it is out of view. */
export function heldOutOfView(el: Element): boolean {
  return el.getAttribute(HELD_ATTR) === OUT_OF_VIEW;
}

/** How many elements are held now (for tests and logs). */
export function heldMotionCount(): number {
  prune();
  return held.size;
}

/** Test seam: nothing hidden, nothing held. */
export function resetHiddenMotionForTests(): void {
  if (hiddenBoxes.size > 0) listen(false);
  hiddenBoxes.clear();
  for (const el of [...held.keys()]) drop(el);
}
