/**
 * The closed cards a turn's lines open. A closed card takes no chat line of the user by itself; one of these does, before
 * the agent's words are filed (thread-chat-first.ts joinBeforeLines). If the user's line joined only at the turn's end, the
 * answer would stand under an older line and the new line would read "No reply yet" for ever. What a line will do is asked
 * of the plan of its own write (status-thread-line.ts planThreadWrites), never decided a second time.
 */
import { planThreadWrites, type StatusThreadLine } from '../sessions/status-thread-line.js';
import type { ThreadsFile } from './threads-model.js';

/** The closed cards of `file` that `lines` open, by id. Pure. */
export function openedByLines(file: ThreadsFile, lines: readonly StatusThreadLine[]): ReadonlySet<string> {
  const closed = new Set(file.threads.filter((t) => t.closed).map((t) => t.id));
  return new Set(planThreadWrites(file, lines, []).writes.filter((w) => w.patch.reopen && closed.has(w.id)).map((w) => w.id));
}
