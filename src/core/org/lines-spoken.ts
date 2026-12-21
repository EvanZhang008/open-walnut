/**
 * The threads a node's own lines spoke for, per node, with when: its status answer's lines
 * (sessions/status-threads.ts applyThreadLines, which a reply's state lines go through too) and a
 * reply's card lines of every kind (reply-card.ts applyReplyCards: a decision, a merge, a close).
 * Walnut's own judges that move a thread's state on a reply leave such a thread alone for any reply
 * no newer than the line: the node knows what it meant, and its line wins (2026-11-29, real use: a
 * reply's card line said waiting for a thread the node had handed to a task; seconds later the
 * answered check (removed 2026-12-19 with threads_each_question) read the same reply, found it explained what he had
 * asked, and marked the thread answered, so his Done showed it with the work still going).
 *
 * In memory, bounded: after a restart nothing is kept, which only lets the check judge as before.
 */

const NODES_MAX = 2000;
const THREADS_MAX = 64;
/** A line older than this speaks for no reply the check still reads (it reads a turn's reply seconds to minutes after). */
const KEEP_MS = 6 * 3600_000;

/** Per node: thread id -> when a line of the node last spoke for it (ms). */
const spoke = new Map<string, Map<string, number>>();

/** A line of node `taskId` spoke for these threads now. */
export function noteLinesSpoken(taskId: string, threadIds: Iterable<string>, atMs: number = Date.now()): void {
  const ids = [...new Set(threadIds)].filter(Boolean);
  if (!ids.length) return;
  const mine = spoke.get(taskId) ?? new Map<string, number>();
  for (const id of ids) { mine.delete(id); mine.set(id, atMs); }
  for (const [id, at] of mine) if (mine.size > THREADS_MAX || atMs - at > KEEP_MS) mine.delete(id);
  spoke.delete(taskId);
  spoke.set(taskId, mine);
  if (spoke.size > NODES_MAX) spoke.delete(spoke.keys().next().value!);
}

/** The threads of `taskId` a line of the node spoke for at `sinceMs` or later. */
export function linesSpokenSince(taskId: string, sinceMs: number): Set<string> {
  const out = new Set<string>();
  for (const [id, at] of spoke.get(taskId) ?? []) if (at >= sinceMs) out.add(id);
  return out;
}

/** Tests only. */
export function resetLinesSpoken(): void { spoke.clear(); }
