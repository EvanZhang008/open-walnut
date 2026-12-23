/**
 * A thread's requests as the cards' Tree and status lines read them, from the stored requests and
 * replies (experiment threads_requests, src/core/org/thread-requests.ts): each request has one status
 * (requestStatus): Needs you, Need you to read, In progress, Done. Pure and browser-safe.
 */
import { requestKey, requestsOf, type RequestStatus, type RequestThread, type ThreadRequestView } from '../../../../src/core/org/thread-requests';
import type { OrgThread } from '@/api/org-threads';
import { isLocalWords } from './thread-drawn-now';
import { THREAD_GROUP_LABELS } from '@open-walnut/thread-groups';
import { STATUS5_WORDS } from '../../../../src/core/org/thread-status5';

/** Where the Threads list keeps its List / Tree choice and the Tree's Closed fold (view-memory.ts). */
export const REQUEST_VIEW_PAGE = 'threads-requests';

/** The statuses, in the order a count line says them. */
export const REQUEST_GROUPS: readonly RequestStatus[] = ['needs', 'fyi', 'working', 'done'];

/** The groups' words: the thread groups' own (thread-groups.ts) and a message's (thread-status5.ts), so a word lives in one place; a finished request reads the finished group's Done. */
export const REQUEST_GROUP_LABEL: Record<RequestStatus, string> = {
  needs: THREAD_GROUP_LABELS.needs,
  fyi: STATUS5_WORDS.read,
  working: 'In progress',
  done: THREAD_GROUP_LABELS.finished,
};

/** One request of one thread, with its key (the thread and its number, or its place). */
export interface RequestEntry {
  t: OrgThread;
  r: ThreadRequestView;
  key: string;
  /** Its place in its thread (0-based), for a request not numbered yet. */
  i: number;
}

/** A request's key: unique across the node's threads. */
export const entryKey = (t: Pick<OrgThread, 'id'>, r: Pick<ThreadRequestView, 'no' | 'node' | 'round'>, i: number): string =>
  `${t.id}|${r.no !== undefined ? requestKey(r.no, r.node) : `${r.round}@${i}`}`;

/** The thread's own number, as drawn ("T12"), or none before it is numbered. */
export const threadNo = (t: OrgThread): string | null => {
  const n = (t as OrgThread & { tno?: number }).tno;
  return Number.isSafeInteger(n) && n! >= 1 ? `T${n}` : null;
};

/** A thread record the Tree draws: the node's own, live (no merged or moved copy, no pointer, no task's thread popped up here). */
export function liveHere(t: OrgThread): boolean {
  if (t.owner || t.mergedInto || t.movedTo) return false;
  return !!t.messages.length || !!t.opener;
}

/**
 * The thread as its requests are read: on a numbered thread, his words drawn before the server files
 * them (thread-drawn-now.ts heardOn) are left out. They carry no number yet, so the old reading would
 * make them, with his earlier words, a request of their own that leaves again when the server answers
 * (2026-12-09: his choice "180 litres" drew a request for a moment and moved what is below it); the
 * card he pressed says what he did meanwhile, and the server's answer brings the filed request.
 */
function asFiled(t: OrgThread): OrgThread {
  const r = t as unknown as RequestThread;
  const numbered = r.opener?.req !== undefined || r.messages.some((m) => m.req !== undefined);
  return numbered && t.messages.some(isLocalWords) ? { ...t, messages: t.messages.filter((m) => !isLocalWords(m)) } : t;
}

/** The requests of a thread, keyed. Pure. */
export function entriesOf(t: OrgThread): RequestEntry[] {
  return requestsOf(asFiled(t) as unknown as RequestThread).map((r, i) => ({ t, r, i, key: entryKey(t, r, i) }));
}

/** "1 needs you · 2 need you to read": a thread's own figure is only its requests' counts (the Tree's rows). */
export function pageCounts(entries: readonly RequestEntry[]): string {
  const parts: string[] = [];
  for (const g of REQUEST_GROUPS) {
    const n = entries.filter((e) => e.r.status === g).length;
    if (n) parts.push(`${n} ${REQUEST_GROUP_LABEL[g].toLowerCase()}`);
  }
  return parts.join(' · ') || 'No requests'; // empty-state-ok: the words of a count line, never a state of its own
}
