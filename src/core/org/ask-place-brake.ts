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
/** A report refused in one window gets one twice as long next, up to this: a rule that never settles must not write for ever. */
const PLACE_WINDOW_MAX_MS = 24 * 60 * 60_000;

const writes = new Map<string, { key: string; since: number; n: number; told: boolean; window: number; refused?: true; later?: ReturnType<typeof setTimeout> }>();

/**
 * One placement of a task's ask: `write` makes it and answers whether it changed a thread, and so does this. `key`: the time of the
 * report asking, so a new report starts its own count, and placing and clearing in turn share one. After PLACE_WRITES_MAX that changed
 * one inside the window the threads stay as they are until it is over, and one warning names the task. `later` runs then, once a
 * window: with no change of the task nothing else would look again, and its question could stay on no card.
 *
 * Only a change counts: nothing follows a write that made none, so it is no step of a loop. Derives made at once read one state and each
 * ask for the same placement, and the first alone finds it to do (2027-01-01: on a busy server three changes counted as six, and a
 * question asked again stood on no card until the window was over).
 */
export async function placeWithin(taskId: string, key: string, write: () => Promise<boolean>, now = Date.now(), later?: () => void): Promise<boolean> {
  const inWindow = () => { const w = writes.get(taskId); return w && w.key === key && now - w.since < w.window ? w : undefined; };
  const w = inWindow();
  if (w && w.n >= PLACE_WRITES_MAX) {
    if (!w.told) log.task.warn('ask threads: an ask was placed again and again and never settled; its threads are left as they are', { taskId, writes: w.n, windowMs: w.window });
    w.told = w.refused = true;
    if (later && !w.later) {
      w.later = setTimeout(() => { w.later = undefined; if (writes.get(taskId) === w) later(); }, w.since + w.window - now);
      w.later.unref?.();
    }
    return false;
  }
  if (!await write()) return false;
  const counted = inWindow();
  if (counted) { counted.n++; return true; }
  const last = writes.get(taskId), same = last?.key === key ? last : undefined;
  writes.delete(taskId);
  writes.set(taskId, { key, since: now, n: 1, told: !!same?.told, window: same?.refused ? Math.min(same.window * 2, PLACE_WINDOW_MAX_MS) : PLACE_WINDOW_MS });
  if (writes.size > 2000) writes.delete(writes.keys().next().value!);
  return true;
}

export function _resetPlaceBrakeForTesting(): void { for (const w of writes.values()) clearTimeout(w.later); writes.clear(); }
