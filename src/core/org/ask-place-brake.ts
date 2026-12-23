/**
 * The brake on placing one ask over and over (thread-report-ask.ts keepAskOnThread). A placement that
 * writes sends a change event, the event derives the task's status again, and the derive asks for the
 * placement again: right when the placement settles after one write, a loop when it never does.
 * 2026-12-23: two threads of one task claimed one decision, each look took the place from one and
 * gave it to the other with a new time, and a 7 MB node was parsed and written back without a pause
 * for three hours (the server's memory went from 1.3 to 10 GB within seconds, over and over).
 * The rule that did it settles now (ask-place-settles.test.ts); this holds for the next one.
 */
import { log } from '../../logging/index.js';

/** Placements for one task's report allowed inside one window: a card closed, merged and placed again takes two or three. */
export const PLACE_WRITES_MAX = 5;
export const PLACE_WINDOW_MS = 60_000;

const writes = new Map<string, { key: string; since: number; n: number; told: boolean }>();

/**
 * Whether this placement may write now; it counts as one when it may. `key`: the time of the report
 * asking, so a new report starts its own count, and placing and clearing in turn share one. Refused,
 * the threads stay as they are until a derive after the window, and one warning names the task.
 */
export function mayPlaceAsk(taskId: string, key: string, now = Date.now()): boolean {
  const w = writes.get(taskId);
  if (!w || w.key !== key || now - w.since >= PLACE_WINDOW_MS) {
    writes.delete(taskId);
    writes.set(taskId, { key, since: now, n: 1, told: w?.key === key && w.told });
    if (writes.size > 2000) writes.delete(writes.keys().next().value!);
    return true;
  }
  if (w.n < PLACE_WRITES_MAX) { w.n++; return true; }
  if (!w.told) {
    w.told = true;
    log.task.warn('ask threads: an ask was placed again and again and never settled; its threads are left as they are', { taskId, writes: w.n, windowMs: PLACE_WINDOW_MS });
  }
  return false;
}

export function _resetPlaceBrakeForTesting(): void { writes.clear(); }
