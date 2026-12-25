/**
 * What `reply` holds beside a text kept whole (`replyWhole`): its head, and under it the one note a
 * merge still writes (thread-merge-carry.ts: the other card's words) or the caller made
 * (threads-model.ts UpdateOpts.noteMade).
 *
 * A write over a result he has not read keeps no copy of it under the new words (2026-12-25, the user:
 * each message is its own card, so no text twice; 95 replies stood on their cards a second time as
 * "Earlier on this card"). That result is a reply of its own on the thread, unread until he reads it
 * (thread-requests-replies.ts fileReplies, replacedWords).
 */
import { EARLIER_MAX, withEarlier } from './thread-one-matter.js';
import { replyHead } from './thread-latest-write.js';

/** How much of `reply` the note may take: its head, its label and the paragraph break. */
const NOTE_ROOM = EARLIER_MAX + 40;

/** What `reply` holds for a part: its head within `max`, and the earlier note under it the way a kept result reads today. Pure. */
export function replyWithEarlier(part: string, earlier: string | undefined, max: number): string {
  if (!earlier) return replyHead(part, max);
  return withEarlier(part.length + NOTE_ROOM <= max ? part : replyHead(part, max - NOTE_ROOM), earlier, max);
}
