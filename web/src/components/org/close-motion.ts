/**
 * The plan of one thread card's leave (experiment threads_close_motion): a plain fade where it
 * stands, then the cards below glide up into its place. One rule for every surface and every kind of
 * leave (2026-12-07, the user, after a card left as a solid striped grey box: he wants the card or
 * box he acknowledged to stay greyed in place for a minute, then go; nothing slides off):
 *
 *  - the stay comes before (ack-stay.ts: his Acknowledge or Follow up greys the card or box in place
 *    for ACK_STAY_MS; a card the node moved, merged or closed under his eyes stays greyed the same
 *    way, saying where it went: leave-motion.ts); this plan is what plays at his Hide all, and at
 *    once with the stays off. A card whose minute is over goes with no motion (stay-minute.ts). No grey box is ever drawn over a card;
 *  - it fades out steadily over OUT_MS from the moment it goes, never standing still;
 *  - once it is as faint as COVER_OPACITY, the cards below start to glide up, slow start and slow
 *    end (motion.css --ease-glide), for a time that grows with the distance (GLIDE_MS_PER_PX, at
 *    least GLIDE_MIN_MS), so up to GLIDE_MAX_PX no frame moves a card more than about 20 px; past it
 *    the glide plays GLIDE_MAX_MS and no longer, so a frame moves a card about 20 px for every
 *    GLIDE_MAX_PX of the distance (about 35 px at 1,600 px, 87 px at 4,000 px: a taller card's
 *    followers glide faster while its copy holds its place above);
 *  - work of the page's on threads still out when it goes holds the fade at its start, the card whole,
 *    until that work has landed and was painted, at most SETTLE_MAX_MS (threads-work.ts,
 *    leave-motion-settle.ts): a redraw his action brings never lands mid-fade;
 *  - with Reduce Motion the card fades where it is (MOTION_MS.fast) and the cards below take their
 *    place at once: nothing slides;
 *  - with motion off (a browser under automation) nothing plays: the card is gone in one frame.
 *
 * Only opacity is animated here and only translate in the glide (leave-glide.ts): what the compositor
 * runs by itself. Pure: the page side (leave-motion.ts) runs the plan.
 */
import { EASE, MOTION_MS, type MotionMode } from '@/utils/motion';

/** When the fade starts, from the leave (ms): at once (a wait for the page's work moves it on). */
export const FADE_AT_MS = 0;
/** The card fades out over this long (ms). */
export const OUT_MS = 230;
/** The card's whole look, from the leave until it is gone (ms). */
export const FADE_MS = FADE_AT_MS + OUT_MS;
/** The cards below start to glide once the card is this faint. */
export const COVER_OPACITY = 0.15;
/** The glide's length per pixel it covers, and its least length (ms). */
export const GLIDE_MS_PER_PX = 1.35;
export const GLIDE_MIN_MS = 220;
/**
 * About one screen of a list (px). A correction of the rows' place further than this (the scroll
 * keeper's room glide, room-glide.ts) takes its place at once: nothing he saw at its start is still in
 * view at its end, so a glide no longer shows where the rows went (2026-12-09: a focus's jump of
 * 36,570 px was glided back over 49 s). The rows below a card that leaves still glide, faster (a jump
 * would draw them over the card's copy holding its place: thread-close-keeps-copies.spec.ts).
 */
export const GLIDE_MAX_PX = 900;
/** The longest any glide plays (ms): GLIDE_MAX_PX at GLIDE_MS_PER_PX, about 1.2 s. */
export const GLIDE_MAX_MS = GLIDE_MAX_PX * GLIDE_MS_PER_PX;
/** Whether a correction of `distance` px is past the cap, taken at once (room-glide.ts). Pure. */
export const pastGlideCap = (distance: number): boolean => Math.abs(distance) > GLIDE_MAX_PX;
/** Reduce Motion: the fade, never slowed. */
export const REDUCED_FADE_MS = MOTION_MS.fast;
/** The glide's curve (motion.css --ease-glide). */
export const GLIDE_EASE = EASE.glide;
/** The most the fade waits for the page's work on threads out at the leave to land and be painted (ms). */
export const SETTLE_MAX_MS = 2_000;
/** The copy leaves the flow this long before its fade, the cards below held by a transform until the glide (leave-motion.ts). */
export const FLIP_AHEAD_MS = 150;

/**
 * How long the cards below take to cover `distance` px, at most GLIDE_MAX_MS. Every glide of a list
 * takes its length from here (room-glide.ts, leave-glide.ts, closePlan), so none plays longer. Pure.
 */
export function glideMs(distance: number): number {
  return Math.min(GLIDE_MAX_MS, Math.max(GLIDE_MIN_MS, Math.abs(distance) * GLIDE_MS_PER_PX));
}

/** When the fade has made the card COVER_OPACITY faint: it fades linearly from FADE_AT_MS. Pure. */
export function coverMs(): number {
  return FADE_AT_MS + OUT_MS * (1 - COVER_OPACITY);
}

/** The opacity of the leaving card `at` ms from the leave (the keyframes below). Pure. */
export function boxOpacityAt(at: number): number {
  if (at <= FADE_AT_MS) return 1;
  return Math.max(0, 1 - (at - FADE_AT_MS) / OUT_MS);
}

export interface ClosePlan {
  /** When it starts to fade, from the leave (ms). */
  fadeAtMs: number;
  /** The card's whole look, from the leave until it is gone (ms). */
  fadeMs: number;
  /** When the cards below start to move (ms): to glide, or to take their place at once. */
  coverMs: number;
  /** How long they glide (0: they take their place at once). */
  glideMs: number;
  /** The leave is over: the card gone and the cards below at rest (ms). */
  totalMs: number;
}

/**
 * The plan for a card whose leaving moves the cards below by `distance` px, in the app's motion
 * mode: the same for a close, a release of greyed cards and a box. Null: nothing plays (motion off).
 * A card held for his pointer (leave-motion.ts) plays the same plan; it only closes up later. Pure.
 */
export function closePlan(distance: number, mode: MotionMode): ClosePlan | null {
  if (mode === 'off') return null;
  if (mode === 'reduced') {
    const fade = FADE_AT_MS + REDUCED_FADE_MS;
    return { fadeAtMs: FADE_AT_MS, fadeMs: fade, coverMs: fade, glideMs: 0, totalMs: fade };
  }
  const cover = coverMs();
  const glide = Math.abs(distance) >= 0.5 ? glideMs(distance) : 0;
  return { fadeAtMs: FADE_AT_MS, fadeMs: FADE_MS, coverMs: cover, glideMs: glide, totalMs: Math.max(FADE_MS, cover + glide) };
}

/** The keyframes of one leave: the card as a whole fades. Pure. */
export function closeFrames(plan: ClosePlan): Keyframe[] {
  return plan.fadeAtMs > 0
    ? [{ opacity: 1 }, { offset: plan.fadeAtMs / plan.fadeMs, opacity: 1 }, { opacity: 0 }]
    : [{ opacity: 1 }, { opacity: 0 }];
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
