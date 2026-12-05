/**
 * Which of his messages the turn that ends had in hand, read from the session's queue at the turn's
 * end: one read of the queue rows that name a thread (reply-card.ts queuedThreads takes its threads
 * from it), and one small rule, queueFateOf, for whether the CLI took one message's row.
 *
 * A row whose CLI holds its line (status `processing`) was taken: the turn saw that message, and only
 * the row's removal, a moment after the CLI answers, is still to come (the race of review round 2,
 * L4). A row still in line (`pending`, `parked`) is a message the turn never saw. A message with no
 * row of its thread that reads as it: unsure (its row left the queue, or its words read otherwise).
 * Kept apart and small so the queue's own fence of a message's row can take its place in one spot.
 */
import type { OrgThread, ThreadMessage } from './threads-model.js';
import { rowMatches } from './thread-answer-rows.js';

/** A queue row that names a thread of his, as read at the turn's end. */
export interface QueueRowSeen {
  thread: string;
  /** His words as the row carries them, the hints taken off. */
  text: string;
  status: 'pending' | 'processing' | 'parked';
  sentBy?: 'person' | 'agent';
}

/** The session's queue rows that name a thread, oldest first. Never throws (unread: none). */
export async function queueRowsOf(sessionId: string): Promise<QueueRowSeen[]> {
  try {
    const [{ getQueue }, { parseHinted }, { threadOfHintText }] = await Promise.all([
      import('../session-message-queue.js'), import('../hints/hint-format.js'), import('./reply-thread.js'),
    ]);
    const out: QueueRowSeen[] = [];
    for (const row of await getQueue(sessionId)) {
      const parsed = parseHinted(row.message);
      const hint = parsed.hints.find((h) => h.kind === 'threads');
      const id = hint ? threadOfHintText(hint.text)?.id : undefined;
      if (id) out.push({ thread: id, text: parsed.text, status: row.status, ...(row.sentBy ? { sentBy: row.sentBy } : {}) });
    }
    return out;
  } catch {
    return [];
  }
}

export type QueueFate = 'taken' | 'waiting' | 'unsure';

/**
 * Whether the CLI took the queue row of his message `m` on thread `t` (see the header): `taken`
 * when every row of `t` that reads as `m` is the CLI's, `waiting` when one is still in line, `unsure`
 * when none reads as it. Read by his words, the one way a row is matched to his message
 * (thread-answer-rows.ts rowMatches). Pure.
 */
export function queueFateOf(t: Pick<OrgThread, 'id'>, m: Pick<ThreadMessage, 'text' | 'images' | 'via' | 'at'>, rows: readonly QueueRowSeen[]): QueueFate {
  const his = rows.filter((r) => r.thread === t.id && rowMatches({ role: 'user', text: r.text, timestamp: m.at, ...(r.sentBy ? { sentBy: r.sentBy } : {}) }, m));
  if (!his.length) return 'unsure';
  return his.every((r) => r.status === 'processing') ? 'taken' : 'waiting';
}
