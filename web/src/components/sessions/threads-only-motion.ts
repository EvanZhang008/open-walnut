/**
 * The motion of Threads only (ThreadsOnlyView; the design page's section 4, 2026-11-30, the user:
 * "ideally with an animation ... think how iOS does it"): a sent message is a small bubble over the
 * box that flies on an arc into the row of the thread it was filed under, and that row gives one
 * small bounce; a new subject's bubble grows into its new row; a thread merged into another flies
 * into that one's row. With less motion asked for, nothing flies: the row only lights up.
 * Plain DOM (Web Animations), so a frame never waits on React.
 */

import { fullMotion } from '@/utils/motion';

/** Less motion asked for (the system setting, or Walnut's own override: utils/motion.ts): nothing flies. */
export function reducedMotion(): boolean {
  return !fullMotion();
}

/** The row lights up a moment (CSS .is-landed): the one sign with reduced motion, and the bounce without. */
export function markLanded(el: Element | null): void {
  if (!el) return;
  el.classList.remove('is-landed');
  // Read layout so the animation starts again on a second landing.
  void (el as HTMLElement).offsetWidth;
  el.classList.add('is-landed');
  window.setTimeout(() => el.classList.remove('is-landed'), 900);
}

/** A ghost drawn inside the view (position: fixed puts it where the window says), gone when it lands. */
function ghost(host: HTMLElement, text: string, at: { left: number; top: number; width?: number; height?: number }, className: string): HTMLDivElement {
  const g = document.createElement('div');
  g.className = className;
  g.textContent = text;
  g.setAttribute('aria-hidden', 'true');
  g.style.left = `${at.left}px`;
  g.style.top = `${at.top}px`;
  if (at.width) g.style.width = `${at.width}px`;
  if (at.height) g.style.height = `${at.height}px`;
  host.appendChild(g);
  return g;
}

/**
 * Fly an element from where it is into `target`: shrinking along an arc. `grow`: a new thread's
 * bubble, which instead takes the row's place and size (it becomes the row). Resolves when done.
 */
export function flyInto(el: HTMLElement, target: Element, grow = false): Promise<void> {
  const from = el.getBoundingClientRect();
  const to = target.getBoundingClientRect();
  if (reducedMotion() || !el.animate) { el.remove(); markLanded(target); return Promise.resolve(); }
  const dx = to.left + (grow ? 0 : to.width / 2 - from.width / 2) - from.left;
  const dy = to.top + (grow ? 0 : to.height / 2 - from.height / 2) - from.top;
  const lift = Math.min(80, Math.abs(dy) * 0.25 + 24);
  const frames: Keyframe[] = grow
    ? [
      { transform: 'translate(0, 0)', width: `${from.width}px`, height: `${from.height}px`, opacity: 1 },
      { offset: 0.55, transform: `translate(${dx * 0.6}px, ${dy * 0.6 - lift}px)`, opacity: 1 },
      { transform: `translate(${dx}px, ${dy}px)`, width: `${to.width}px`, height: `${to.height}px`, opacity: 0.2 },
    ]
    : [
      { transform: 'translate(0, 0) scale(1)', opacity: 1 },
      { offset: 0.55, transform: `translate(${dx * 0.6}px, ${dy * 0.6 - lift}px) scale(0.7)`, opacity: 1 },
      { transform: `translate(${dx}px, ${dy}px) scale(0.25)`, opacity: 0 },
    ];
  const run = el.animate(frames, { duration: grow ? 560 : 520, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', fill: 'forwards' });
  return run.finished.then(() => undefined, () => undefined).then(() => { el.remove(); markLanded(target); });
}

/** A thread merged into another: a copy of its old row flies into the row it joined. */
export function flyMerged(host: HTMLElement, title: string, from: DOMRect, target: Element): void {
  const g = ghost(host, title, { left: from.left, top: from.top, width: from.width, height: from.height }, 'threads-only-ghost-row');
  void flyInto(g, target);
}

/** The bubble of a message just sent, over the box it left. */
export function sentBubble(host: HTMLElement, text: string, from: { left: number; top: number; width: number }): HTMLDivElement {
  const g = ghost(host, text, { left: from.left + 16, top: from.top - 44 }, 'threads-only-bubble');
  g.style.maxWidth = `${Math.max(160, Math.min(360, from.width - 32))}px`;
  return g;
}
