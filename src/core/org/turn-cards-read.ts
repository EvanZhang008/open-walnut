/**
 * Which turn ends of a node's sessions had their card lines read and written (reply-card.ts
 * applyReplyCards, threads_card_stream in force), counted per session in memory and listed on every
 * thread of the node's Threads read (`cards_read`, routes/org-threads-v1.ts). The live card (web
 * card-stream.ts) keeps a thread's words after its turn ended until the stored card answers anew, or
 * until this count moved: the server's own word that the turn's lines are written and gave that
 * thread nothing, so its stored card stands (review round 2, L2). Each count is announced
 * (org-threads:changed, kind cards-read), so a page reads the threads again even when no thread
 * changed. A restart starts every count again; a page that reads a changed count drops the words.
 * The threads have the field from the first read on, empty till a turn ends: a field that comes later is a
 * change of every thread, and the whole list went out again at the first turn end after each restart.
 */
import { bus, EventNames } from '../event-bus.js';

const read = new Map<string, Map<string, number>>();
/** A node's sessions kept, newest last: a page reads only its own session's count. */
const SESSIONS_MAX = 8;

/** A turn end of `sid` on node `taskId` wrote its card lines: count it, and say so to the pages. */
export function noteTurnCardsRead(taskId: string, sid: string): void {
  const counts = read.get(taskId) ?? new Map<string, number>();
  const n = (counts.get(sid) ?? 0) + 1;
  counts.delete(sid);
  counts.set(sid, n);
  while (counts.size > SESSIONS_MAX) counts.delete(counts.keys().next().value!);
  read.set(taskId, counts);
  bus.emit(EventNames.ORG_THREADS_CHANGED, { taskId, kind: 'cards-read' }, ['web-ui'], { source: 'org-threads' });
}

/** The counts of node `taskId`, by session; empty when none of its turn ends wrote lines yet. */
export function turnCardsRead(taskId: string): Record<string, number> {
  return Object.fromEntries(read.get(taskId) ?? []);
}

