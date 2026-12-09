/**
 * Room the scroll keeper kept at a box's top goes as a glide, never a jump of the whole list
 * (useScrollAnchor's release; 2026-12-05, the brief of a recording: room no one reads at must close,
 * "gliding the rows up, not stay as a hole"). Each child of the box moves from where it was drawn
 * (`shift` px below where it stands now; above for a negative one) back to its place, at the speed
 * and on the curve of a card's close (close-motion.ts), so one list never moves two ways.
 */
import { GLIDE_EASE, glideMs, pastGlideCap } from '@/components/org/close-motion';
import { fullMotion } from '@/utils/motion';

/**
 * The glides started: every child of `box` with a box of its own. None under reduced or no motion,
 * for less than half a pixel, or past the glide's cap (pastGlideCap: the rows are at their place at once).
 */
export function glideRows(box: HTMLElement, shift: number): Animation[] {
  if (Math.abs(shift) < 0.5 || pastGlideCap(shift) || !fullMotion()) return [];
  const ms = glideMs(shift);
  const out: Animation[] = [];
  for (const el of Array.from(box.children)) {
    if (!(el instanceof HTMLElement) || typeof el.animate !== 'function' || el.getClientRects().length === 0) continue;
    out.push(el.animate([{ translate: `0 ${shift}px` }, { translate: '0 0' }], { duration: ms, easing: GLIDE_EASE }));
  }
  return out;
}

/** Where the rows of `box` stand: the top of its first child with a box (null with none). */
export function rowsTop(box: HTMLElement): number | null {
  for (const el of Array.from(box.children)) if (el.getClientRects().length > 0) return el.getBoundingClientRect().top;
  return null;
}

/** Glides that still play, ended at their place at once (the keeper is about to measure the rows). */
export function endGlides(glides: Animation[]): void {
  for (const a of glides.splice(0)) if (a.playState !== 'finished') a.finish();
}

/**
 * `read` with every glide still playing seeked to its end for the moment (the rows at their place),
 * then put back where it was: the keeper measures and holds rows where they stand, never mid-way.
 */
export function atRest(glides: Animation[], read: () => void): void {
  const playing = glides.filter((a) => a.playState === 'running' || a.playState === 'paused');
  if (!playing.length) { glides.length = 0; read(); return; }
  const at = playing.map((a) => a.currentTime);
  for (const a of playing) a.currentTime = Number(a.effect?.getComputedTiming().endTime ?? 0);
  try { read(); } finally { playing.forEach((a, i) => { a.currentTime = at[i]!; }); }
}

/**
 * How far the rows are drawn from their place now (px, below it for a positive one): the translate
 * of a glide still playing, read from a row the page still holds; 0 with none playing.
 */
export function glideLeft(glides: Animation[]): number {
  for (const a of glides) {
    if (a.playState !== 'running' && a.playState !== 'paused') continue;
    const el = (a.effect as KeyframeEffect | null)?.target as Element | null | undefined;
    if (!el?.isConnected) continue;
    const y = getComputedStyle(el).translate.split(/\s+/)[1];
    return y ? parseFloat(y) || 0 : 0;
  }
  return 0;
}

/**
 * The glides for a new move of the rows' place by `shift`: they start where the rows are drawn now,
 * a glide still playing carrying the offset it has left into the new one (2026-12-05, the ackhold4
 * review: ended at once, two releases within a glide's time showed a jump), the old ones ended.
 */
export function glideOn(glides: Animation[], box: HTMLElement, shift: number): Animation[] {
  const from = shift + glideLeft(glides);
  endGlides(glides);
  return glideRows(box, from);
}
