/**
 * What the close motion did, said once per close in real use (experiment threads_close_motion): one
 * structured log row for each motion that played, with the kind of leave, how long it took from the
 * card's going to its end, how many frames the page drew meanwhile and the longest gap between them,
 * the phase that gap fell in (hold, fade, glide: close-motion.ts), the longest gap inside the fade
 * and the glide alone (a gap while the card still stands shows nothing, so it is no stutter), and how
 * long the fade waited for the page's work before it began (`holdMs`, leave-motion-settle.ts; no
 * grey phase: none is drawn).
 * One answer of a card he acknowledged alone (an entry) says `part: 'entry'`.
 *
 * His own leave already has its row ('card he took away: left', useOrgThreads.ts markLeft): that row
 * waits for this report (whenMotionReports) and carries it, played or skipped and why, so his leave
 * stays one row. Any other close the motion played (the agent's, a read's) gets a row of its own here.
 * tests/web/leave-motion-costs.test.ts.
 */
import { log } from '@/utils/log';
import { cardsIn, type Removed } from './leave-motion-parts';

/** The kind of leave: his own action, the agent's close (or a read's), one held for his pointer, or one another card took the place of. */
export type LeaveKind = 'his' | 'agent' | 'held' | 'swap';

/** The phases of a leave as it plays (close-motion.ts): standing while the fade waits for the page's work, fading, the cards below gliding. */
export type MotionPhase = 'hold' | 'fade' | 'glide';

export interface FrameCount {
  frames: number;
  longestGapMs: number;
  /** The phase the frame that ended the longest gap was drawn in. */
  longestGapPhase: MotionPhase;
  /** The longest gap inside the fade and the glide alone (only its part from the fade's start on). */
  motionGapMs: number;
}

export type MotionReport =
  | ({ played: true; kind: LeaveKind; part?: 'entry'; ms: number; holdMs: number; mode: string; surface: boolean; ended: 'done' | 'cut short' } & FrameCount)
  | { played: false; why: string };

/** His own leaves waiting for the motion's word, by thread id: each called once. */
const waiting = new Map<string, (r: MotionReport) => void>();

/** His own leave's row waits for the motion's report of this thread; returns the way to stop waiting. */
export function whenMotionReports(threadId: string, then: (r: MotionReport) => void): () => void {
  waiting.set(threadId, then);
  return () => { if (waiting.get(threadId) === then) waiting.delete(threadId); };
}

/** Some of his own leaves wait for a report (a skip is said only to them: it has no row of its own). */
export const reportsWaiting = (): boolean => waiting.size > 0;

/** The motion did this for these threads: to his own leave's row, else (a motion that played) a row of its own. `alone`: always its own row (an entry's, never his card's). */
export function reportLeave(ids: readonly string[], r: MotionReport, alone = false): void {
  for (const id of alone ? [] : ids) {
    const then = waiting.get(id);
    if (!then) continue;
    waiting.delete(id);
    then(r);
    return;
  }
  if (r.played) log.info('org-threads', 'card left with the close motion', { threadId: ids[0], threadIds: ids.length > 1 ? ids : undefined, ...r });
}

/** When each phase of a leave began as it played (performance.now()): its fade's start, its glide's (null: none). */
export interface PlayedPhases { fadeAt: number; coverAt: number | null }

/** The phase `t` falls in. Pure. */
export function phaseAt(t: number, p: PlayedPhases): MotionPhase {
  if (t < p.fadeAt) return 'hold';
  return p.coverAt === null || t < p.coverAt ? 'fade' : 'glide';
}

/**
 * The frames drawn from `at` (each frame's stamp, until `end`), read by phase: how many, the longest
 * gap and the phase of the frame that ended it, and the longest gap inside the fade and glide. The
 * wait from the last frame to `end` counts as a gap ending at `end`. Pure.
 */
export function readFrames(at: number, stamps: readonly number[], end: number, p: PlayedPhases): FrameCount {
  let last = at;
  let longest = 0;
  let phase: MotionPhase = phaseAt(at, p);
  let motion = 0;
  for (const t of [...stamps, end]) {
    const gap = t - last;
    if (gap > longest) { longest = gap; phase = phaseAt(t, p); }
    if (t > p.fadeAt) motion = Math.max(motion, t - Math.max(last, p.fadeAt));
    last = Math.max(last, t);
  }
  return { frames: stamps.length, longestGapMs: Math.round(longest), longestGapPhase: phase, motionGapMs: Math.round(motion) };
}

/** Counts the frames the page draws from `at` (performance.now()) until it is stopped with the phases as they played. */
export function countFrames(at: number): (p: PlayedPhases) => FrameCount {
  const stamps: number[] = [];
  let on = true;
  const tick = (ts: number) => {
    if (!on) return;
    stamps.push(ts);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return (p) => {
    on = false;
    return readFrames(at, stamps, performance.now(), p);
  };
}

/** His own leaves among what went (`removed`), told why no motion played (nothing else is said: a card no one took away is no news). */
export function reportSkipped(removed: readonly Removed[], why: string): void {
  if (!reportsWaiting()) return;
  for (const r of removed) for (const c of cardsIn(r.node)) if (c.dataset.threadId) reportLeave([c.dataset.threadId], { played: false, why });
}
