/**
 * What the reply saw: an answered message always; any other unless it is a line of his still in the
 * session's queue (`queued`, reply-queued.ts: per message, a line it cannot place fences its whole
 * thread), or it was filed after the turn ended (`endedAt`). Read by the card lines' writer (reply-card.ts).
 */
import { queuedUnread, type QueuedLines } from './reply-queued.js';
import type { OrgThread, ThreadMessage } from './threads-model.js';

export interface ReplySaw { queued: QueuedLines; endedAt?: string }

/** The reply saw his message `m` of `t` (ReplySaw). Pure. */
export const sawMessage = (t: OrgThread, m: ThreadMessage, saw: ReplySaw): boolean => !!m.answer || (!queuedUnread(t, saw.queued, m) && !(saw.endedAt && m.at > saw.endedAt));

/** The thread's newest message the reply saw ('' for none): a newer one fences the line out. Pure. */
export function seenUpTo(t: OrgThread, saw: ReplySaw): string {
  for (let i = t.messages.length - 1; i >= 0; i--) if (sawMessage(t, t.messages[i], saw)) return t.messages[i].id;
  return '';
}
