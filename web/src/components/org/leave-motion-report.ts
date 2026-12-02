/**
 * What the close motion did, said once per close in real use (experiment threads_close_motion): one
 * structured log row for each motion that played, with the kind of leave, how long it took from the
 * card's going to its end, how many frames the page drew meanwhile and the longest gap between them.
 *
 * His own leave already has its row ('card he took away: left', useOrgThreads.ts markLeft): that row
 * waits for this report (whenMotionReports) and carries it, played or skipped and why, so his leave
 * stays one row. Any other close the motion played (the agent's, a read's) gets a row of its own here.
 * tests/web/leave-motion-costs.test.ts.
 */
import { log } from '@/utils/log';

/** The kind of leave: his own action, the agent's close (or a read's), one held for his pointer, or one another card took the place of. */
export type LeaveKind = 'his' | 'agent' | 'held' | 'swap';

export type MotionReport =
  | { played: true; kind: LeaveKind; ms: number; frames: number; longestGapMs: number; mode: string; surface: boolean; ended: 'done' | 'cut short' }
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

/** The motion did this for these threads: to his own leave's row, else (a motion that played) a row of its own. */
export function reportLeave(ids: readonly string[], r: MotionReport): void {
  for (const id of ids) {
    const then = waiting.get(id);
    if (!then) continue;
    waiting.delete(id);
    then(r);
    return;
  }
  if (r.played) log.info('org-threads', 'card left with the close motion', { threadId: ids[0], threadIds: ids.length > 1 ? ids : undefined, ...r });
}

/** Counts the frames the page draws from `at` (performance.now()) until it is stopped: how many, and the longest gap. */
export function countFrames(at: number): () => { frames: number; longestGapMs: number } {
  let frames = 0;
  let last = at;
  let longest = 0;
  let on = true;
  const tick = (ts: number) => {
    if (!on) return;
    frames += 1;
    longest = Math.max(longest, ts - last);
    last = ts;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return () => {
    on = false;
    longest = Math.max(longest, performance.now() - last);
    return { frames, longestGapMs: Math.round(longest) };
  };
}
