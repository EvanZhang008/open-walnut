/**
 * A turn end whose words hold a card line that is not read says so, with why, in one row: every
 * completed turn end with a card line, heard once, has a "reply card lines" outcome (applied, refused,
 * or this; a turn that ended in an error and a second hearing of the same end write none, as before),
 * so a line that went nowhere is never silent (2026-12-12, a test server: a turn end read a task the session hooks
 * had cached before Threads were turned on, session-hooks/payload.ts, and its line was dropped with no
 * row; tests/e2e/reply-card-fresh-task.test.ts).
 */
import { log } from '../../logging/index.js';
import { hasCardLine } from '../../lib/card-tag.js';
import { keepsThreads } from './keeps-threads.js';
import type { Task } from '../types.js';

/** The words a turn end is read with: its last words and every message of the turn. */
export interface TurnEndText { reply: string | undefined; replies?: readonly string[] }

/** One row when `words` hold a card line that is not read, with `why`. */
export function noteLinesNotRead(taskId: string, sessionId: string, words: TurnEndText, why: string): void {
  if (![words.reply, ...(words.replies ?? [])].some((text) => hasCardLine(text))) return;
  log.task.info('reply card lines: not read', { taskId, sessionId, why });
}

/**
 * Why a turn end of `task` reads no card lines on this server, else null (then they are read). With a
 * reason and a card line in `words`, the row above.
 */
export async function linesOff(task: Task, sessionId: string, words: TurnEndText): Promise<string | null> {
  const { isFollower } = await import('../server-role.js');
  const why = isFollower() ? 'a follower reads no lines' : !keepsThreads(task) ? 'the task keeps no Threads' : null;
  if (why) noteLinesNotRead(task.id, sessionId, words, why);
  return why;
}
