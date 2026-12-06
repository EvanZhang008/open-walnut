/**
 * The plan of one thread card's close (experiment threads_close_motion). The user picked the look
 * from a clickable prototype of two motions (2026-12-01): the card first becomes a grey box, and the
 * grey box fades away; only then do the cards below glide up into its place. On 2026-12-04 he asked
 * for the grey box to stay as a placeholder for about three seconds before it fades:
 *
 *  - within GREY_MS the whole card is a solid grey box with still diagonal stripes, nothing of it
 *    showing through, a short label at its top left (2026-12-05, his pick: ack-box.ts);
 *  - the grey box stands still for HOLD_MS, keeping the card's size and place: nothing moves;
 *  - it then fades out steadily over OUT_MS, never standing still;
 *  - once it is as faint as COVER_OPACITY, the cards below start to glide up, slow start and slow
 *    end (motion.css --ease-glide), for a time that grows with the distance (GLIDE_MS_PER_PX, at
 *    least GLIDE_MIN_MS), so no frame moves a card more than about 20 px: about 3.6 s in all for
 *    a card of 237 px;
 *  - the redraws his action brings (the server's answer, the read after it) land in the hold, where a
 *    late frame shows nothing: a fade about to start while the page's work on threads is out
 *    (SETTLE_GUARD_MS before it) waits until that work has landed and was painted, at most
 *    SETTLE_MAX_MS more (threads-work.ts);
 *  - with Reduce Motion the grey box and its hold stay (they are no motion), then the card fades
 *    where it is (MOTION_MS.fast) and the cards below take their place at once: nothing slides;
 *  - with motion off (a browser under automation) nothing plays: the card is gone in one frame.
 *
 * Only opacity is animated here and only translate in the glide (leave-glide.ts): what the compositor
 * runs by itself. Pure: the page side (leave-motion.ts) runs the plan.
 */
import { EASE, MOTION_MS, type MotionMode } from '@/utils/motion';

/** The card is a grey box by then (ms). */
export const GREY_MS = 80;
/** The grey box stands still this long once it is grey (ms): his placeholder. */
export const HOLD_MS = 3_000;
/** When the grey box starts to fade, from the close (ms). */
export const FADE_AT_MS = GREY_MS + HOLD_MS;
/** The grey box fades out over this long (ms). */
export const OUT_MS = 230;
/** The card's whole look, from the close until it is gone (ms). */
export const FADE_MS = FADE_AT_MS + OUT_MS;
/** The cards below start to glide once the grey box is this faint. */
export const COVER_OPACITY = 0.15;
/** The glide's length per pixel it covers, and its least length (ms). */
export const GLIDE_MS_PER_PX = 1.35;
export const GLIDE_MIN_MS = 220;
/** Reduce Motion: the fade, never slowed. */
export const REDUCED_FADE_MS = MOTION_MS.fast;
/** The glide's curve (motion.css --ease-glide). */
export const GLIDE_EASE = EASE.glide;
/** Work on threads out this long before the fade holds the fade until it landed and was painted (ms). */
export const SETTLE_GUARD_MS = 500;
/** The most the fade waits for that, past the hold (ms). */
export const SETTLE_MAX_MS = 2_000;
/** The copy leaves the flow this long before its fade, the cards below held by a transform until the glide (leave-motion.ts). */
export const FLIP_AHEAD_MS = 150;

/** How long the cards below take to cover `distance` px. Pure. */
export function glideMs(distance: number): number {
  return Math.max(GLIDE_MIN_MS, Math.abs(distance) * GLIDE_MS_PER_PX);
}

/** When the fade has made the box COVER_OPACITY faint: it is opaque until FADE_AT_MS, then fades linearly. Pure. */
export function coverMs(): number {
  return FADE_AT_MS + OUT_MS * (1 - COVER_OPACITY);
}

/** The opacity of the grey box `at` ms from the close (the keyframes below). Pure. */
export function boxOpacityAt(at: number): number {
  if (at <= FADE_AT_MS) return 1;
  return Math.max(0, 1 - (at - FADE_AT_MS) / OUT_MS);
}

export interface ClosePlan {
  /** The card turns into a grey box (every mode that plays). */
  grey: boolean;
  /** How long the grey box stands still (ms). */
  holdMs: number;
  /** When it starts to fade, from the close (ms). */
  fadeAtMs: number;
  /** The card's whole look, from the close until it is gone (ms). */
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
 * mode. Null: nothing plays (motion off). A card held for his pointer (leave-motion.ts) plays the same
 * plan; it only closes up later. Pure.
 */
export function closePlan(distance: number, mode: MotionMode): ClosePlan | null {
  if (mode === 'off') return null;
  const base = { grey: true, holdMs: HOLD_MS, fadeAtMs: FADE_AT_MS };
  if (mode === 'reduced') {
    const fade = FADE_AT_MS + REDUCED_FADE_MS;
    return { ...base, fadeMs: fade, coverMs: fade, glideMs: 0, totalMs: fade };
  }
  const cover = coverMs();
  const glide = Math.abs(distance) >= 0.5 ? glideMs(distance) : 0;
  return { ...base, fadeMs: FADE_MS, coverMs: cover, glideMs: glide, totalMs: Math.max(FADE_MS, cover + glide) };
}

/**
 * The plan for greyed cards whose list's timer ran out (experiment threads_ack_stays,
 * ack-stay-release.ts): grey already, so no grey box and no hold; they fade over OUT_MS and, once
 * COVER_OPACITY faint, the cards below glide as in a close. Null: they go at once (Reduce Motion,
 * motion off). Pure.
 */
export function releasePlan(distance: number, mode: MotionMode): ClosePlan | null {
  if (mode !== 'full') return null;
  const cover = OUT_MS * (1 - COVER_OPACITY);
  const glide = Math.abs(distance) >= 0.5 ? glideMs(distance) : 0;
  return { grey: false, holdMs: 0, fadeAtMs: 0, fadeMs: OUT_MS, coverMs: cover, glideMs: glide, totalMs: Math.max(OUT_MS, cover + glide) };
}

/** The keyframes of one close: the card as a whole, and the grey box over it (ack-box.ts). Pure. */
export function closeFrames(plan: ClosePlan): { box: Keyframe[]; grey: Keyframe[] } {
  const k = GREY_MS / plan.fadeMs;
  return {
    box: [{ opacity: 1 }, { offset: plan.fadeAtMs / plan.fadeMs, opacity: 1 }, { opacity: 0 }],
    grey: [{ opacity: 0 }, { offset: k, opacity: 1 }, { opacity: 1 }],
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
