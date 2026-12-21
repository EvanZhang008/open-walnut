/**
 * Each conversation shows its own status; the thread's status comes from them (experiment
 * threads_conversation_status; 2026-12-15, the user: "Thread has a status, the conversation each has
 * its own status", "a thread is a super set, basically each thread is one task").
 *
 * A conversation is one request of the stored model (src/core/org/thread-requests.ts): his message with
 * its replies, or the first post an agent opened the thread with. Its status is the ONE rule there
 * (requestStatus, read through requestsOf as the retired request view reads it: request-view-model.ts
 * entriesOf). A thread is the level above, like a task over its subtasks: its status is the most urgent
 * of its conversations (Needs you > For your information > In progress > Done), never anything else (a
 * linked task still working changes nothing: the conversations say where it stands).
 *
 * The thread's own word is the server's five-status when it serves one (`status5`, stage 2 of his
 * design: src/core/org/thread-status5.ts, Need you to decide > Need you to read > WIP > Wait > Done);
 * a thread served without it reads today's rule above. Each box keeps its conversation's word.
 *
 * A thread with no request data (written before the numbers, or the store switch off: every request
 * only derived) gets none here, and the card keeps today's word. Pure.
 */
import { REQUEST_STATUSES, type RequestStatus, type ThreadRequestView } from '../../../../src/core/org/thread-requests';
import { STATUS5_WORDS, THREAD_STATUSES5, type Status5, type ThreadStatus5 } from '../../../../src/core/org/thread-status5';
import type { NoticeTone } from '@/components/common/NoticeCard';
import type { OrgThread } from '@/api/org-threads';
import { GROUP_DOT, type ThreadBadge } from './thread-badge';
import { entriesOf, REQUEST_GROUP_LABEL } from './request-view-model';

/** How a status is drawn: its word (the retired request view's group word), its tone (NoticeStatus) and the head's dot (the old card's group dot). */
export interface StatusLook { word: string; tone: NoticeTone; dot: string }

/** A card head's status: a conversation's (today's rule) or the thread's five-status the server served. */
export type HeadStatus = RequestStatus | ThreadStatus5;

/**
 * THE one table: every RequestStatus and every five-status placed (tests/web/conversation-status.test.ts
 * fails on one that is not). Red only where it needs him, green while the agent has it, grey otherwise,
 * as the card's dots. Both say Done the same way.
 */
export const STATUS_LOOK: Record<HeadStatus, StatusLook> = {
  needs: { word: REQUEST_GROUP_LABEL.needs, tone: 'error', dot: GROUP_DOT.needs },
  fyi: { word: REQUEST_GROUP_LABEL.fyi, tone: 'muted', dot: GROUP_DOT.read },
  working: { word: REQUEST_GROUP_LABEL.working, tone: 'ok', dot: GROUP_DOT.working },
  done: { word: REQUEST_GROUP_LABEL.done, tone: 'muted', dot: GROUP_DOT.finished },
  decide: { word: STATUS5_WORDS.decide, tone: 'error', dot: GROUP_DOT.needs },
  read: { word: STATUS5_WORDS.read, tone: 'muted', dot: GROUP_DOT.read },
  wip: { word: STATUS5_WORDS.wip, tone: 'ok', dot: GROUP_DOT.working },
  wait: { word: STATUS5_WORDS.wait, tone: 'muted', dot: GROUP_DOT.waiting },
};

/** Most urgent first: the order the one rule lists them in. */
export const URGENCY: readonly RequestStatus[] = REQUEST_STATUSES;

/** The most urgent of conversations' statuses (today's rule); none without any. Pure. */
export function mostUrgentOf(statuses: readonly RequestStatus[]): RequestStatus | null {
  for (const s of URGENCY) if (statuses.includes(s)) return s;
  return null;
}

/** A thread as the server serves it with threads_conversation_status on: its five-status beside it. */
export type ServedStatus5 = { status5?: Status5 };

/**
 * The thread's status: the five-status the server served (`status5`), else today's rule, the most
 * urgent of its conversations' `statuses`; none without either. Pure.
 */
export function threadStatusOf(t: ServedStatus5, statuses: readonly RequestStatus[]): HeadStatus | null {
  const served = t.status5?.thread;
  if (served && (THREAD_STATUSES5 as readonly string[]).includes(served)) return served;
  return mostUrgentOf(statuses);
}

/** A thread's conversations and its status (threadStatusOf). */
export interface ThreadConversations { requests: ThreadRequestView[]; status: HeadStatus }

/**
 * The thread's conversations and its status. The served five-status is read first, whatever the thread
 * holds: a thread with no request data (every request only derived) gets it for its head and no
 * conversations for its boxes (they draw no word, as before). Without it, null for such a thread (the
 * card keeps today's word). Pure.
 */
export function conversationsOf(t: OrgThread & ServedStatus5): ThreadConversations | null {
  const served = threadStatusOf(t, []);
  const requests = entriesOf(t).map((e) => e.r);
  if (!requests.some((r) => !r.derived)) return served ? { requests: [], status: served } : null;
  const status = served ?? threadStatusOf(t, requests.map((r) => r.status));
  return status ? { requests, status } : null;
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
  if (hits.length) return mostUrgentOf(hits.map((r) => r.status));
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
