/**
 * The closed cards a turn's lines open (2026-12-27: he wrote in the chat, the agent answered with a line for a card it had
 * closed, and the new words stood under his old line, for the line he had just written joined the card only at the turn's
 * end; it read "No reply yet" for ever). A closed card takes no chat line of his by itself; one of these does, before the
 * words are filed (thread-chat-first.ts joinBeforeLines). What a line will do is asked of the plan of its own write
 * (status-thread-line.ts planThreadWrites), never decided a second time.
 */
import { planThreadWrites, type StatusThreadLine } from '../sessions/status-thread-line.js';
import type { ThreadsFile } from './threads-model.js';

/** The closed cards of `file` that `lines` open, by id. Pure. */
export function openedByLines(file: ThreadsFile, lines: readonly StatusThreadLine[]): ReadonlySet<string> {
  const closed = new Set(file.threads.filter((t) => t.closed).map((t) => t.id));
  return new Set(planThreadWrites(file, lines, []).writes.filter((w) => w.patch.reopen && closed.has(w.id)).map((w) => w.id));
}
