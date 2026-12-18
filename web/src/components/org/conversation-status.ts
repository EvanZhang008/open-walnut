/**
 * Each conversation shows its own status; the thread's status comes from them (experiment
 * threads_conversation_status; 2026-12-15, the user: "Thread has a status, the conversation each has
 * its own status", "a thread is a super set, basically each thread is one task").
 *
 * A conversation is one request of the stored model (src/core/org/thread-requests.ts): his message with
 * its replies, or the first post an agent opened the thread with. Its status is the ONE rule there
 * (requestStatus, read through requestsOf as the new Threads screen reads it: request-view-model.ts
 * entriesOf). A thread is the level above, like a task over its subtasks: its status is the most urgent
 * of its conversations (Needs you > For your information > In progress > Done), never anything else (a
 * linked task still working changes nothing: the conversations say where it stands).
 *
 * A thread with no request data (written before the numbers, or the store switch off: every request
 * only derived) gets none here, and the card keeps today's word. Pure.
 */
import { REQUEST_STATUSES, type RequestStatus, type ThreadRequestView } from '../../../../src/core/org/thread-requests';
import type { NoticeTone } from '@/components/common/NoticeCard';
import type { OrgThread } from '@/api/org-threads';
import { GROUP_DOT, type ThreadBadge } from './thread-badge';
import { entriesOf, REQUEST_GROUP_LABEL } from './request-view-model';

/** How a status is drawn: its word (the new screen's group word), its tone (NoticeStatus) and the head's dot (the old card's group dot). */
export interface StatusLook { word: string; tone: NoticeTone; dot: string }

/**
 * THE one table: every RequestStatus placed (tests/web/conversation-status.test.ts fails on one that is
 * not). Red only where it needs him, green while the agent has it, grey otherwise, as the card's dots.
 */
export const STATUS_LOOK: Record<RequestStatus, StatusLook> = {
  needs: { word: REQUEST_GROUP_LABEL.needs, tone: 'error', dot: GROUP_DOT.needs },
  fyi: { word: REQUEST_GROUP_LABEL.fyi, tone: 'muted', dot: GROUP_DOT.read },
  working: { word: REQUEST_GROUP_LABEL.working, tone: 'ok', dot: GROUP_DOT.working },
  done: { word: REQUEST_GROUP_LABEL.done, tone: 'muted', dot: GROUP_DOT.finished },
};

/** Most urgent first: the order the one rule lists them in. */
export const URGENCY: readonly RequestStatus[] = REQUEST_STATUSES;

/** The thread's status from its conversations' statuses: the most urgent one; none without any. Pure. */
export function threadStatusOf(statuses: readonly RequestStatus[]): RequestStatus | null {
  for (const s of URGENCY) if (statuses.includes(s)) return s;
  return null;
}

/** A thread's conversations and its status from them. */
export interface ThreadConversations { requests: ThreadRequestView[]; status: RequestStatus }

/** The thread's conversations, or null when it holds no request data (every request only derived). Pure. */
export function conversationsOf(t: OrgThread): ThreadConversations | null {
  const requests = entriesOf(t).map((e) => e.r);
  if (!requests.some((r) => !r.derived)) return null;
  const status = threadStatusOf(requests.map((r) => r.status));
  return status ? { requests, status } : null;
}

/**
 * The conversations a card draws while his stay on it holds (`held`: his press greyed it, or a box of
 * it, ack-stay.ts): `was`, what it drew just before the hold began, every status word and the head's
 * with them. His press is itself a write: it can file the thread's first numbered request (a thread
 * that read as derived requests drew no status) or mark replies read, so the words drawn `now` would
 * come, go or change under his hand and move or resize the card he pressed (2026-12-18: 16 to 47 px
 * on four stay walks). Not held (the stay ended, or none): `now`. Pure.
 */
export function heldConversationsOf(was: ThreadConversations | null, now: ThreadConversations | null, held: boolean): ThreadConversations | null {
  return held ? was : now;
}

/** What names a box of a card: its key (its first message's id, `opener`, `decision`), its kind, his messages and its words. */
export interface BoxRef { key: string; kind?: string; messages?: ReadonlyArray<{ id: string }>; text?: string }

const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();

/**
 * The status of the conversation a box of the card draws, for EVERY box (the user, 12-16: every box
 * says its status; tests/web/conversation-status.test.ts enumerates BOX_KINDS): by his messages in it
 * (several requests: the most urgent), the opener box by the first post's request, a decision box with
 * none of his words by the request whose decision stands. The node's own news (an update, an earlier
 * update, the note it carried) is a reply stored under a request too (its `summary` source): the
 * request holding a reply with its words, else the newest, the one the thread's summary speaks for.
 * Any other box with no request of its own reads the newest. None only with no request at all. Pure.
 */
export function boxStatusOf(c: ThreadConversations, b: BoxRef): RequestStatus | null {
  const ids = b.messages?.length ? b.messages.map((m) => m.id) : [b.key];
  const hits = c.requests.filter((r) => r.messageIds.some((id) => ids.includes(id)));
  if (hits.length) return threadStatusOf(hits.map((r) => r.status));
  const newest = c.requests[c.requests.length - 1]?.status ?? null;
  if (b.kind === 'opener' || b.key === 'opener') return c.requests.find((r) => r.from !== 'person' && !r.messageIds.length)?.status ?? newest;
  if (b.kind === 'decision') return c.requests.some((r) => r.status === 'needs') ? 'needs' : newest;
  const words = b.text ? flat(b.text) : '';
  if (words) {
    const held = c.requests.filter((r) => r.replies.some((x) => x.from !== 'answer' && flat(x.text) === words));
    if (held.length) return held[held.length - 1]!.status;
  }
  return newest;
}

/** The card head's badge with the thread's own status (its word and dot); the group, and all it drives, stays the list's. Pure. */
export function headBadgeOf(badge: ThreadBadge, c: Pick<ThreadConversations, 'status'> | null): ThreadBadge {
  if (!c) return badge;
  const look = STATUS_LOOK[c.status];
  return { ...badge, label: look.word, dot: look.dot };
}
