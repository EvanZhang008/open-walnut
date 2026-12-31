/**
 * What the reply saw: no line of his the session had not read when the turn ended (`queued`, by the one rule
 * reply-queued.ts queuedUnread: still in its queue, per message, a line it cannot place fences its whole thread; or
 * taken after the end, answered since or not); nor one with no answer filed after the turn ended (`endedAt`), or that reached the turn after
 * the last line it wrote on that card (`unread`, turn-arrivals.ts afterTheLines). Read by the card lines' writer (reply-card.ts).
 */
import { queuedUnread, type QueuedLines } from './reply-queued.js';
import type { OrgThread, ThreadMessage } from './threads-model.js';

export interface ReplySaw { queued: QueuedLines; endedAt?: string; unread?: (t: OrgThread, m: ThreadMessage) => boolean }

/** The reply saw his message `m` of `t` (ReplySaw). Pure. */
export const sawMessage = (t: OrgThread, m: ThreadMessage, saw: ReplySaw): boolean => !queuedUnread(t, saw.queued, m) && (!!m.answer || !((saw.endedAt && m.at > saw.endedAt) || saw.unread?.(t, m)));

/** The thread's newest message the reply saw ('' for none): a newer one fences the line out. Pure. */
export function seenUpTo(t: OrgThread, saw: ReplySaw): string {
  for (let i = t.messages.length - 1; i >= 0; i--) if (sawMessage(t, t.messages[i], saw)) return t.messages[i].id;
  return '';
}
