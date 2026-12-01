/**
 * The note on his reply that the task already read whole in thread_get while the reply waited in
 * its queue (org/thread-reply.ts repliesSeenByOwner). The reply still goes as his own message after
 * the turn (a read never takes it back, 2026-11-30), so without this note a task that read "send
 * the revised email" mid-turn, sent it and closed the thread would get the same words again as a
 * fresh request and act twice.
 *
 * Not a registry hint: no trigger decides it, one read does, and it rides only that one row,
 * written into it in the queue (or, when another host holds the row, riding the task's next
 * message). About 230 bytes, once per reply read early; nothing on any other message.
 */
import { hintKindsIn, renderHintBlock } from './hint-format.js';

export const THREAD_SEEN_HINT = 'thread-seen';

export interface SeenReply { threadId: string; seenAt: string }

/** The note's words for the replies a row carries that were read early. */
export function threadSeenText(seen: readonly SeenReply[]): string {
  const where = seen.map((s) => `${s.threadId} at ${s.seenAt.slice(0, 16).replace('T', ' ')} UTC`).join(', ');
  return `You already read these words whole in thread_get (${where}), during an earlier turn. Do only what they ask that is not done yet, and say so in one line.`;
}

/** The row's text with the note after it; a row that already has one is left as it is. */
export function withThreadSeenNote(raw: string, seen: readonly SeenReply[]): string {
  if (!seen.length || hintKindsIn(raw).includes(THREAD_SEEN_HINT)) return raw;
  return `${raw}\n\n${renderHintBlock(THREAD_SEEN_HINT, threadSeenText(seen))}`;
}
