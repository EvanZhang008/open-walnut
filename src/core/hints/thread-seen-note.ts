/**
 * The note on his reply that the task already read whole in thread_get while the reply waited in
 * its queue (org/thread-reply.ts repliesSeenByOwner). The reply still goes as his own message after
 * the turn (a read never takes it back, 2026-11-30), so without this note a task that read "send
 * the revised email" mid-turn, sent it and closed the thread would get the same words again as a
 * fresh request and act twice.
 *
 * Not a registry hint: no trigger decides it, one read does, and it is written into that one queue
 * row while it still waits there. One block per reply read early, keyed by its message id (a row
 * may carry replies of several threads): about 260 bytes each; nothing on any other message.
 */
import { hintBlocksIn, renderHintBlock } from './hint-format.js';

export const THREAD_SEEN_HINT = 'thread-seen';

export interface SeenReply { threadId: string; messageId: string; seenAt: string }

/** The note's words for one reply read early. */
export function threadSeenText(s: SeenReply): string {
  return `You already read his message ${s.messageId} in thread ${s.threadId} whole in thread_get at ${s.seenAt.slice(0, 16).replace('T', ' ')} UTC, during an earlier turn. Do only what it asks that is not done yet, and say so in one line.`;
}

const label = (messageId: string) => `Walnut (${THREAD_SEEN_HINT} ${messageId}):`;

/** The row's text with one note after it for each reply in `seen` it does not note yet. */
export function withThreadSeenNote(raw: string, seen: readonly SeenReply[]): string {
  const has = hintBlocksIn(raw).join('\n');
  const add = seen.filter((s) => !has.includes(label(s.messageId)));
  if (!add.length) return raw;
  return `${raw}\n\n${add.map((s) => renderHintBlock(THREAD_SEEN_HINT, threadSeenText(s), s.messageId)).join('\n')}`;
}
