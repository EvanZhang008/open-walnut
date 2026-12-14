/**
 * No animation without end runs where nobody can see it.
 *
 * Home stays mounted while another page shows (App.tsx, utils/home-away.ts), and its task panel
 * stays mounted while collapsed (width 0, opacity 0). An animation of infinite iterations in either
 * still asks the engine for every frame: on a copy of the user's data in WebKit, seven Working
 * glyphs breathing in the collapsed task panel held the page to 3 to 21 frames in 4 s, against about
 * 240 with them stopped, while the main thread sat free (2026-12-13).
 *
 * So a box that hides holds the motion inside it: each running infinite animation in it is paused,
 * and one that starts in it while it is hidden (a task that begins to work) is paused as it starts.
 * When the box shows again, each one held plays on from where it stopped, unless another hidden box
 * still holds it (the task panel inside Home behind /org).
 *
 * Done with the animations' own pause and play, not a stylesheet rule: a rule under Home's away
 * class restyles what it names inside Home on every page switch (home-away-kept-scrollers.test.ts
 * allows none), and a CSS animation once paused or played by script no longer follows
 * `animation-play-state` (nothing in the app sets it), so the two ways could not be mixed. Only CSS
 * animations send the start event a hold catches; the app starts no endless one from script.
 * Guards: tests/e2e/browser/hidden-animations.spec.ts, tests/web/hidden-motion.test.ts.
 */

/** Each hidden box, with how many holds it has (a box shows only when its last hold lets go). */
const hiddenBoxes = new Map<Element, number>();
const held = new Set<Animation>();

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

/** Forgets the ones that ended or left the page, so a long hide keeps no removed rows alive. */
function prune(): void {
  for (const a of held) {
    const t = targetOf(a);
    if (!t || !t.isConnected || a.playState === 'idle') held.delete(a);
  }
}

function holdIn(el: Element): void {
  for (const a of el.getAnimations({ subtree: true })) {
    if (a.playState !== 'running' || !endless(a)) continue;
    a.pause();
    held.add(a);
  }
}

/** An animation that starts inside a hidden box is held at once. */
function onAnimationStart(e: Event): void {
  const el = e.target as Element | null;
  if (el && typeof el.getAnimations === 'function' && insideHidden(el)) holdIn(el);
}

function onAnimationGone(): void {
  prune();
}

function listen(on: boolean): void {
  const doc = typeof document !== 'undefined' ? document : null;
  if (!doc) return;
  const fn = on ? doc.addEventListener.bind(doc) : doc.removeEventListener.bind(doc);
  fn('animationstart', onAnimationStart, true);
  fn('animationcancel', onAnimationGone, true);
}

/** Every one held whose target no hidden box holds any more plays on. */
function release(): void {
  prune();
  for (const a of [...held]) {
    if (insideHidden(targetOf(a)!)) continue;
    held.delete(a);
    if (a.playState === 'paused') a.play();
  }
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

/** What is held now (for tests and logs). */
export function heldMotionCount(): number {
  prune();
  return held.size;
}

/** Test seam: nothing hidden, nothing held. */
export function resetHiddenMotionForTests(): void {
  if (hiddenBoxes.size > 0) listen(false);
  hiddenBoxes.clear();
  held.clear();
}
