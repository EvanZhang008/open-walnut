/**
 * A closed thread past its week (CLOSED_KEEP_MS) is out of sight and stays stored: no reader and no
 * write by id finds it, and nothing deletes it, for it may hold his words or an answer that stand
 * nowhere else. The database leaves such rows out as it reads (threads-db.ts readNodeRows); this is
 * the same rule for a threads file, which is read whole. Which cards it takes: threads-model.ts
 * closedSinceMs, and never one that a thread in sight hangs under. Pure.
 */
import { CLOSED_KEEP_MS, closedSinceMs, type OrgThread, type ThreadsFile } from './threads-model.js';
import { withMessagesOf } from './threads-merge.js';
import { parentIds } from './thread-layers-view.js';

/** The ids out of sight at `now`, and when the next one goes. */
function pastWeek(threads: readonly OrgThread[], now: number): { ids: Set<string>; until: number } {
  const ids = new Set<string>();
  let until = Infinity;
  for (const t of threads) {
    const since = closedSinceMs(t);
    if (since === null) continue;
    if (now - since > CLOSED_KEEP_MS) ids.add(t.id); else until = Math.min(until, since + CLOSED_KEEP_MS + 1);
  }
  // A parent in sight holds its own parent: again until none comes back.
  for (let size = -1; ids.size && ids.size !== size;) {
    size = ids.size;
    for (const id of parentIds(threads.filter((t) => !ids.has(t.id)))) ids.delete(id);
  }
  return { ids, until };
}

/** `stored` as its readers see it, and until when; `stored` itself when every card is in sight. */
export function inSight<F extends Pick<ThreadsFile, 'threads'>>(stored: F, now = Date.now()): { file: F; until: number } {
  const { ids, until } = pastWeek(stored.threads, now);
  return { file: ids.size ? { ...stored, threads: stored.threads.filter((t) => !ids.has(t.id)) } : stored, until };
}

/** `step` made on what is in sight, and the rest put back where it stood. A card written again under the id of one out of sight keeps that one's messages too. */
export function writeInSight(stored: ThreadsFile, step: (seen: ThreadsFile) => ThreadsFile, now = Date.now()): ThreadsFile {
  const { file: seen } = inSight(stored, now);
  const made = step(seen);
  if (seen === stored) return made;
  if (made === seen) return stored;
  const shown = new Set(seen.threads.map((t) => t.id));
  const threads = [...made.threads];
  stored.threads.forEach((t, i) => {
    if (shown.has(t.id)) return;
    const again = threads.findIndex((m) => m.id === t.id);
    if (again < 0) threads.splice(Math.min(i, threads.length), 0, t); else threads[again] = withMessagesOf(threads[again]!, t);
  });
  return { ...made, threads };
}
