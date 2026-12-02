/**
 * The plan of one thread card's close (experiment threads_close_motion), as the user picked it from
 * a clickable prototype of two motions (2026-12-01): the card first becomes a grey box, and the grey
 * box slowly fades away; only then do the cards below glide up into its place.
 *
 *  - within GREY_MS the whole card is a clearly grey box, its words down to a third under the grey;
 *  - the grey box then fades out steadily over OUT_MS, never standing still;
 *  - once it is as faint as COVER_OPACITY, the cards below start to glide up, slow start and slow
 *    end (motion.css --ease-glide), for a time that grows with the distance (GLIDE_MS_PER_PX, at
 *    least GLIDE_MIN_MS), so no frame moves a card more than about 20 px: about 0.59 s in all for
 *    a card of 237 px;
 *  - with Reduce Motion the card only fades where it is (MOTION_MS.fast), and the cards below take
 *    their place at once: nothing slides (motion.css: the fades stay, every slide goes);
 *  - with motion off (a browser under automation) nothing plays: the card is gone in one frame.
 *
 * Pure: the page side (leave-motion.ts) runs the plan.
 */
import { EASE, MOTION_MS, type MotionMode } from '@/utils/motion';

/** The card is a grey box by then (ms). */
export const GREY_MS = 80;
/** The grey box fades out over this long after that (ms). */
export const OUT_MS = 230;
/** The whole fade of the card (ms). */
export const FADE_MS = GREY_MS + OUT_MS;
/** The card's words under the grey: a third of their strength. */
export const WORDS_OPACITY = 0.33;
/** The cards below start to glide once the grey box is this faint. */
export const COVER_OPACITY = 0.15;
/** The glide's length per pixel it covers, and its least length (ms). */
export const GLIDE_MS_PER_PX = 1.35;
export const GLIDE_MIN_MS = 220;
/** Reduce Motion: the fade alone, never slowed. */
export const REDUCED_FADE_MS = MOTION_MS.fast;
/** The glide's curve (motion.css --ease-glide). */
export const GLIDE_EASE = EASE.glide;

/** How long the cards below take to cover `distance` px. Pure. */
export function glideMs(distance: number): number {
  return Math.max(GLIDE_MIN_MS, Math.abs(distance) * GLIDE_MS_PER_PX);
}

/** When the fade has made the box COVER_OPACITY faint: it is opaque until GREY_MS, then fades linearly. Pure. */
export function coverMs(): number {
  return GREY_MS + OUT_MS * (1 - COVER_OPACITY);
}

/** The opacity of the grey box `at` ms into its fade (the keyframes below). Pure. */
export function boxOpacityAt(at: number): number {
  if (at <= GREY_MS) return 1;
  return Math.max(0, 1 - (at - GREY_MS) / OUT_MS);
}

export interface ClosePlan {
  /** The card turns grey (full motion) or only fades (Reduce Motion). */
  grey: boolean;
  /** The card's fade, from the close (ms). */
  fadeMs: number;
  /** When the cards below start to move (ms): to glide, or to take their place at once. */
  coverMs: number;
  /** How long they glide (0: they take their place at once). */
  glideMs: number;
  /** The close is over: the card gone and the cards below at rest (ms). */
  totalMs: number;
}

/**
 * The plan for a card whose leaving moves the cards below by `distance` px, in the app's motion
 * mode. Null: nothing plays (motion off). `held`: the card fades in its place and keeps it while
 * the person reads a card below it; the cards below move only once he leaves, so the plan starts
 * there, with no wait. Pure.
 */
export function closePlan(distance: number, mode: MotionMode, held = false): ClosePlan | null {
  if (mode === 'off') return null;
  const moves = Math.abs(distance) >= 0.5;
  if (mode === 'reduced') {
    const cover = held ? 0 : REDUCED_FADE_MS;
    return { grey: false, fadeMs: REDUCED_FADE_MS, coverMs: cover, glideMs: 0, totalMs: Math.max(REDUCED_FADE_MS, cover) };
  }
  const cover = held ? 0 : coverMs();
  const glide = moves ? glideMs(distance) : 0;
  return { grey: true, fadeMs: FADE_MS, coverMs: cover, glideMs: glide, totalMs: Math.max(held ? 0 : FADE_MS, cover + glide) };
}

/** The keyframes of one close: the card as a whole, the grey layer under its words, its words. Pure. */
export function closeFrames(plan: ClosePlan): { box: Keyframe[]; grey: Keyframe[]; words: Keyframe[] } {
  if (!plan.grey) return { box: [{ opacity: 1 }, { opacity: 0 }], grey: [], words: [] };
  const k = GREY_MS / FADE_MS;
  return {
    box: [{ opacity: 1 }, { offset: k, opacity: 1 }, { opacity: 0 }],
    grey: [{ opacity: 0 }, { offset: k, opacity: 1 }, { opacity: 1 }],
    words: [{ opacity: 1 }, { offset: k, opacity: WORDS_OPACITY }, { opacity: WORDS_OPACITY }],
  };
}

/**
 * A CSS cubic Bezier timing curve (x1, y1, x2, y2) as a function of time (0..1) to progress
 * (0..1), solved the way engines do (Newton steps, then bisection). Pure.
 */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const ax = 3 * x1 - 3 * x2 + 1, bx = 3 * x2 - 6 * x1, cx = 3 * x1;
  const ay = 3 * y1 - 3 * y2 + 1, by = 3 * y2 - 6 * y1, cy = 3 * y1;
  const x = (s: number) => ((ax * s + bx) * s + cx) * s;
  const y = (s: number) => ((ay * s + by) * s + cy) * s;
  const dx = (s: number) => (3 * ax * s + 2 * bx) * s + cx;
  return (t) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    let s = t;
    for (let i = 0; i < 8; i++) {
      const e = x(s) - t;
      if (Math.abs(e) < 1e-7) return y(s);
      const d = dx(s);
      if (Math.abs(d) < 1e-6) break;
      s -= e / d;
    }
    let lo = 0, hi = 1;
    s = t;
    for (let i = 0; i < 40; i++) {
      if (x(s) < t) lo = s; else hi = s;
      s = (lo + hi) / 2;
    }
    return y(s);
  };
}

/** The four numbers of a CSS cubic Bezier timing function. Pure. */
export function bezierOf(css: string): [number, number, number, number] {
  const n = css.match(/-?\d*\.?\d+/g)?.map(Number) ?? [];
  if (n.length !== 4) throw new Error(`not a cubic-bezier: ${css}`);
  return [n[0]!, n[1]!, n[2]!, n[3]!];
}

/** The most a card moves in one frame (`frameMs`) while it glides `distance` px on the glide curve. Pure. */
export function peakStepPx(distance: number, frameMs = 1000 / 60): number {
  const ease = cubicBezier(...bezierOf(GLIDE_EASE));
  const ms = glideMs(distance);
  let peak = 0;
  let was = 0;
  for (let at = frameMs; at < ms + frameMs; at += frameMs) {
    const now = ease(Math.min(1, at / ms)) * Math.abs(distance);
    peak = Math.max(peak, now - was);
    was = now;
  }
  return peak;
}
