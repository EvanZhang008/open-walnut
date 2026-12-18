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
 * Guards: tests/e2e/browser/hidden-animations.spec.ts, tests/web/hidden-motion.test.ts.
 */
import '@/styles/held-motion.css';

/** The mark on an element whose animations are held (styles/held-motion.css pauses them). */
export const HELD_ATTR = 'data-motion-held';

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
/** The elements that carry the mark. */
const held = new Set<Element>();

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

function mark(el: Element): void {
  if (held.has(el)) return;
  held.add(el);
  el.setAttribute(HELD_ATTR, '');
}

function unmark(el: Element): void {
  held.delete(el);
  el.removeAttribute(HELD_ATTR);
}

/** Whether `el`, or its ::before or ::after, still carries an endless animation. */
function carriesEndless(el: Element): boolean {
  return el.getAnimations({ subtree: true }).some((a) => targetOf(a) === el && endless(a));
}

/** Lets go of the ones that left the page, so a long hide keeps no removed rows alive. */
function prune(): void {
  for (const el of held) if (!el.isConnected) unmark(el);
}

/** Marks each element in `el`, itself too, that carries a running endless animation. */
function holdIn(el: Element): void {
  for (const a of el.getAnimations({ subtree: true })) {
    const t = targetOf(a);
    if (t && a.playState === 'running' && endless(a)) mark(t);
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
  if (el && held.has(el) && !carriesEndless(el)) unmark(el);
}

function listen(on: boolean): void {
  const doc = typeof document !== 'undefined' ? document : null;
  if (!doc) return;
  const fn = on ? doc.addEventListener.bind(doc) : doc.removeEventListener.bind(doc);
  fn('animationstart', onAnimationStart, true);
  fn('animationcancel', onAnimationGone, true);
}

/** Every marked element that no hidden box holds any more loses its mark: its animations play on. */
function release(): void {
  prune();
  for (const el of [...held]) if (!insideHidden(el)) unmark(el);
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

/** How many elements are held now (for tests and logs). */
export function heldMotionCount(): number {
  prune();
  return held.size;
}

/** Test seam: nothing hidden, nothing held. */
export function resetHiddenMotionForTests(): void {
  if (hiddenBoxes.size > 0) listen(false);
  hiddenBoxes.clear();
  for (const el of [...held]) unmark(el);
}
