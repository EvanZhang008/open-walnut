/**
 * A thread's requests as the cards' Tree and status lines read them, from the stored requests and
 * replies (experiment threads_requests, src/core/org/thread-requests.ts): each request has one status
 * (requestStatus): Needs you, WIP, Done. Pure and browser-safe.
 */
import { requestKey, requestsOf, type RequestStatus, type RequestThread, type ThreadRequestView } from '../../../../src/core/org/thread-requests';
import type { OrgThread } from '@/api/org-threads';
import { isLocalWords } from './thread-drawn-now';
import { STATUS5_WORDS } from '../../../../src/core/org/thread-status5';

/** Where the Threads list keeps its List / Tree choice and the Tree's Closed fold (view-memory.ts). */
export const REQUEST_VIEW_PAGE = 'threads-requests';

/** The statuses, in the order a count line says them. */
export const REQUEST_GROUPS: readonly RequestStatus[] = ['needs', 'fyi', 'working', 'done'];

/** The groups' words, from the one table (thread-status5.ts). */
export const REQUEST_GROUP_LABEL: Record<RequestStatus, string> = {
  needs: STATUS5_WORDS.decide,
  fyi: STATUS5_WORDS.read,
  working: STATUS5_WORDS.wip,
  done: STATUS5_WORDS.done,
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

/**
 * The thread as its requests are read: on a numbered thread, his words drawn before the server files
 * them (thread-drawn-now.ts heardOn) are left out. They carry no number yet, so the old reading would
 * make them, with his earlier words, a request of their own that leaves again when the server answers
 * (2026-12-09: his choice "180 litres" drew a request for a moment and moved what is below it); the
 * card he pressed says what he did meanwhile, and the server's answer brings the filed request.
 */
export function asFiled(t: OrgThread): OrgThread {
  const r = t as unknown as RequestThread;
  const numbered = r.opener?.req !== undefined || r.messages.some((m) => m.req !== undefined);
  return numbered && t.messages.some(isLocalWords) ? { ...t, messages: t.messages.filter((m) => !isLocalWords(m)) } : t;
}

/** The requests of a thread, keyed. Pure. */
export function entriesOf(t: OrgThread): RequestEntry[] {
  return requestsOf(asFiled(t) as unknown as RequestThread).map((r, i) => ({ t, r, i, key: entryKey(t, r, i) }));
}

/** "3 needs you · 1 WIP": a thread's own figure is only its requests' counts (the Tree's rows). */
export function pageCounts(entries: readonly RequestEntry[]): string {
  const parts: string[] = [];
  for (const word of new Set(REQUEST_GROUPS.map((g) => REQUEST_GROUP_LABEL[g]))) {
    const n = entries.filter((e) => REQUEST_GROUP_LABEL[e.r.status] === word).length;
    if (n) parts.push(`${n} ${word === STATUS5_WORDS.wip ? word : word.toLowerCase()}`);
  }
  return parts.join(' · ') || 'No requests'; // empty-state-ok: the words of a count line, never a state of its own
}
