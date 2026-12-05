/**
 * The fade of a close waits for the page's own work (experiment threads_close_motion, close-motion.ts).
 *
 * His action brings redraws of every list of its node: the server's answer to his write, the read
 * after it, a read a change of its task starts (threads-work.ts). In a list of 40 long cards each
 * one holds the main thread for 100 ms and more, and when one lands while the grey box fades or the
 * cards below glide, a frame is late and the motion stutters (2026-12-04, measured at density:
 * tests/e2e/browser/thread-close-motion-density.spec.ts). They land in the hold, where the box stands
 * still and a late frame shows nothing; one still out SETTLE_GUARD_MS before the fade, or starting
 * from then until the fade, holds the fade where it stands (the box still grey and whole) until no
 * work is out and two frames were drawn after it, at most SETTLE_MAX_MS past the hold in all. Then the
 * fade, and its clock to closing up, play on from where they were.
 */
import { SETTLE_GUARD_MS, SETTLE_MAX_MS, closeFrames, closePlan } from './close-motion';
import { motionMode } from '@/utils/motion';
import { onThreadsWorkStart, threadsWorkOut, whenThreadsIdle } from './threads-work';
import type { Ghost } from './leave-motion-run';

/** The grey box has not started to fade yet (on its own clock, which a wait holds). */
export function beforeFade(g: Ghost): boolean {
  const t = g.boxFade?.currentTime;
  return !!g.plan && t !== null && t !== undefined && Number(t) < g.plan.fadeAtMs;
}

/** What runs on the close's clock and waits with it: its fades, and its clock to closing up while it fades. */
function clocks(g: Ghost): Animation[] {
  return g.state === 'fade' && g.timer ? [...g.fades, g.timer] : [...g.fades];
}

/** From SETTLE_GUARD_MS before the fade on, work out on threads holds it (see above). */
export function guardFade(g: Ghost): void {
  const plan = g.plan;
  if (!plan) return;
  const at = g.el.animate([], { duration: Math.max(0, plan.fadeAtMs - SETTLE_GUARD_MS) });
  at.startTime = g.at;
  g.stops.push(() => at.cancel());
  at.finished.then(() => {
    if (g.state === 'done' || !beforeFade(g)) return;
    // Not once it left the flow at the end of its hold (leave-motion-run.ts armFlip): its glide is set
    // to its time then, and work that starts in the last moment of the hold lands as it may.
    g.stops.push(onThreadsWorkStart(() => { if (g.state !== 'done' && beforeFade(g) && !(g.state === 'out' && g.slides.length)) waitForWork(g); }));
    if (threadsWorkOut() > 0) waitForWork(g);
  }, () => {});
}

function waitForWork(g: Ghost): void {
  if (g.pausedAt !== null) return;
  const left = SETTLE_MAX_MS - g.extra;
  if (left <= 0) return;
  for (const a of clocks(g)) a.pause();
  g.pausedAt = performance.now();
  let on = true;
  const go = () => {
    if (!on) return;
    on = false;
    stopIdle();
    bound.cancel();
    resume(g);
  };
  // Landed, and painted: two frames after the last of it.
  const stopIdle = whenThreadsIdle(() => requestAnimationFrame(() => requestAnimationFrame(go)));
  const bound = g.el.animate([], { duration: left });
  bound.finished.then(go, () => {});
  g.stops.push(() => { on = false; stopIdle(); bound.cancel(); });
}

/** The fade plays on from where it waited. */
function resume(g: Ghost): void {
  if (g.pausedAt === null) return;
  g.extra += performance.now() - g.pausedAt;
  g.pausedAt = null;
  if (g.state === 'done') return;
  for (const a of clocks(g)) a.play();
}

/** How long its fade waited so far, the wait now included (ms). */
export const waitedMs = (g: Ghost): number => g.extra + (g.pausedAt === null ? 0 : performance.now() - g.pausedAt);

/** A clock started while it waits (the close-up after a held card was let go) waits with it. */
export function waitsWith(g: Ghost, a: Animation): void {
  if (g.pausedAt !== null) a.pause();
}

/**
 * `el` (what leaves with the copy: the group React removed around it, a row of his leave kept as it
 * stood) fades as the copy does, on its own clock (a wait for the page's work holds it too); before
 * the copy's fade began, fade() times it with the rest.
 */
export function onCopyClock(g: Ghost, el: Element): void {
  const plan = g.plan ?? closePlan(1, motionMode());
  if (!plan) return;
  const a = el.animate(closeFrames(plan).box, { duration: plan.fadeMs, easing: 'linear', fill: 'forwards' });
  a.startTime = g.at;
  if (g.boxFade) { a.currentTime = g.boxFade.currentTime; waitsWith(g, a); }
  g.fades.push(a);
}
