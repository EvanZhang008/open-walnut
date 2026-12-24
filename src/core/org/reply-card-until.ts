/**
 * A snoozed line's time: until="4h" puts the thread aside until then, by the same snooze thread_update
 * writes, so the session is woken at that time (thread-snooze-wake.ts) and need not call a tool for it. One that
 * also has something for him to read (`aside`) stays in his sight until he read it (thread-view.ts snoozedNow). A
 * line with no time keeps the one that runs, else it gets WAIT_HOURS (thread-wait-time.ts) and the session
 * is told so once.
 */
import type { CardTag } from '../../lib/card-tag.js';
import { refusal, type LineRefusal } from './reply-card-told.js';
import { parseSnoozeUntil, type ThreadsFile } from './threads-model.js';
import { snoozeRaisedNote } from './thread-snooze-times.js';
import { WAIT_HOURS, waitRuns, withWaitTime } from './thread-wait-time.js';

/** Why the store would refuse `until`, counted from `at` (passed, over a year), or null. Pure. */
export function untilError(until: string, at: string): unknown {
  try { parseSnoozeUntil(until, at); return null; } catch (err) { return err; }
}

/**
 * Written after the line's state and words and the answers of the turn, so they are not news that ends it.
 * `spoke`: the threads whose line was taken. `before`: the threads as they were before the lines.
 * `endedAt`: when the turn ended; until="4h" counts from there, so an end read again gives the same time.
 * A time the store refuses is told, and the line's state stands. Never throws.
 */
export async function writeUntil(taskId: string, cards: readonly CardTag[], spoke: ReadonlySet<string>, before: ThreadsFile, endedAt: string | undefined): Promise<LineRefusal[]> {
  const { patchThread, readThreads } = await import('./threads-store.js');
  const now = new Date().toISOString();
  const from = endedAt ?? now;
  const told: LineRefusal[] = [];
  for (const c of cards) {
    if (!(c.state === 'waiting' || c.aside) || !spoke.has(c.thread)) continue;
    const wrong = c.until ? untilError(c.until, from) : null;
    try {
      if (c.until && !wrong) {
        const until = parseSnoozeUntil(c.until, from);
        const raised = snoozeRaisedNote(await patchThread(taskId, c.thread, { snooze: until }, `task:${taskId}`), until, `task:${taskId}`);
        if (raised) told.push(refusal.shortUntil(c, raised));
        continue;
      }
      let t = (await readThreads(taskId)).threads.find((x) => x.id === c.thread);
      if (!t) continue;
      const kept = t.snoozed?.at === before.threads.find((x) => x.id === c.thread)?.snoozed?.at;
      // None runs: the line changed nothing on a thread that waited with no time, or an answer of this turn, filed after the line's write, ended the one it set.
      const ran = waitRuns(t, Date.parse(now));
      if (!ran) {
        // Closed, moved, or no wait of the session's.
        if (withWaitTime(t, `task:${taskId}`, now) === t) continue;
        t = await patchThread(taskId, c.thread, { snooze: `${WAIT_HOURS}h` }, `task:${taskId}`);
      }
      if (wrong) told.push(refusal.until(c, wrong, t.snoozed!.until));
      else if (!ran || !kept) told.push(refusal.noUntil(c, WAIT_HOURS));
    } catch (err) {
      told.push(refusal.until(c, err));
    }
  }
  return told;
}
