/**
 * A snoozed line's time: until="4h" puts the thread aside until then, by the same snooze thread_update
 * writes, so the session is woken at that time (thread-snooze-wake.ts) and need not call a tool for it. One that
 * also has something for him to read (`aside`) stays in his sight until he read it (thread-view.ts snoozedNow). A
 * line with no time keeps the one that runs, else it gets a default (thread-wait-time.ts) and the session
 * is told so once. One he set himself and that runs stands, whatever the line says: a done closes no such card (status-thread-line.ts
 * linePatch), and the session is told until when it is aside.
 */
import type { CardTag } from '../../lib/card-tag.js';
import { refusal, type LineRefusal } from './reply-card-told.js';
import { hisSnoozeRuns, parseSnoozeUntil, type ThreadsFile } from './threads-model.js';
import { hisSnoozeNote, snoozeRaisedNote } from './thread-snooze-times.js';
import { DEFAULT_WAIT_WORDS, waitRuns, withWaitTime } from './thread-wait-time.js';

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
  const { patchThread, putDefaultWaits, readThreads } = await import('./threads-store.js');
  const now = new Date().toISOString();
  const from = endedAt ?? now;
  const by = `task:${taskId}` as const;
  const told: LineRefusal[] = [];
  for (const c of cards) {
    if (c.state === 'done' && !c.words && spoke.has(c.thread)) {
      const t = (await readThreads(taskId)).threads.find((x) => x.id === c.thread);
      if (t && !t.closed && hisSnoozeRuns(t, now)) told.push(refusal.hisSnooze(c, `He put this card aside himself until ${t.snoozed!.until}, so your done did not close it: it comes back to him then. Nothing more to do.`, t.snoozed!.until));
      continue;
    }
    if (!(c.state === 'waiting' || c.aside) || !spoke.has(c.thread)) continue;
    const wrong = c.until ? untilError(c.until, from) : null;
    try {
      if (c.until && !wrong) {
        const until = parseSnoozeUntil(c.until, from);
        const after = await patchThread(taskId, c.thread, { snooze: until }, by);
        const raised = snoozeRaisedNote(after, until, by), his = hisSnoozeNote(after, until, by);
        if (raised) told.push(refusal.shortUntil(c, raised));
        if (his) told.push(refusal.hisSnooze(c, his));
        continue;
      }
      let t = (await readThreads(taskId)).threads.find((x) => x.id === c.thread);
      if (!t) continue;
      const kept = t.snoozed?.at === before.threads.find((x) => x.id === c.thread)?.snoozed?.at;
      // None runs: the line changed nothing on a thread that waited with no time, or an answer of this turn, filed after the line's write, ended the one it set.
      const ran = waitRuns(t, Date.parse(now));
      const timed = withWaitTime(t, by, now);
      if (timed !== t) {
        await putDefaultWaits(taskId, (x) => (x.id === c.thread ? withWaitTime(x, by, now).snoozed : undefined));
        t = timed;
      } else if (!ran) continue; // Closed, moved, or no wait of the session's.
      if (wrong) told.push(refusal.until(c, wrong, t.snoozed!.until));
      else if ((!ran || !kept) && t.snoozed!.byDefault) told.push(refusal.noUntil(c, DEFAULT_WAIT_WORDS));
    } catch (err) {
      told.push(refusal.until(c, err));
    }
  }
  return told;
}
