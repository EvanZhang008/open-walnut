/**
 * Threads -> search documents (experiment threads_search), and a hit back to what a client needs.
 *
 * One document per REQUEST of a thread (thread-requests.ts requestsOf, which reads a numbered thread
 * and an old one written before numbers the same way): his words in the summary column, every reply
 * under it in the note, the thread's title in the title column, and in meta the agent that keeps
 * the thread, the request's number and its status. A thread holding no request (a node's own thread
 * with only its summary) is one thread-level document. A merged or moved thread's pointer holds no
 * conversation and has no document: its requests are documents of the thread that holds them now.
 *
 * The key (`ref`) is `<node>/<thread>/<head>`, the head being the request's first message id or
 * `opener` (the node's first post) or `thread`. A merge, move or split re-keys a request: the
 * node's sync (thread-index.ts) writes the node's documents and removes every other of its keys.
 *
 * Pure: no store, no index.
 */
import type { Doc } from '../../lib/hybrid-search/index.js';
import { isPointerThread, requestsOf, type RequestStatus, type ThreadRequestView } from '../org/thread-requests.js';
import type { OrgThread } from '../org/threads-model.js';
import { FOR_INFO_LABEL } from '../org/thread-group-label.js';
import { USER_STATE_LABELS } from '../user-status.js';

export const THREAD_DOC_KIND = 'thread';
/** Bump when the document shape changes: it salts every thread doc's content hash. */
const THREAD_DOC_FORMAT = 'tv2';

export interface ThreadNode {
  /** The task whose Threads hold the thread (Main, a lead, a task with Threads). */
  taskId: string;
  /** Its title, for the agent's name in the document. */
  title?: string;
}

/** What a client needs to show a thread hit and open it. */
export interface ThreadHit {
  /** The task whose Threads hold it. */
  node: string;
  threadId: string;
  /** The request's number on its node (#57); absent for a request of a thread not numbered yet. */
  req?: number;
  /** The request's first message (his), when it has one. */
  messageId?: string;
  status?: RequestStatus;
  /** He or the node closed the thread. */
  closed: boolean;
  /** The request's status is Done or the thread is closed. */
  done: boolean;
  /** The request's newest time (ISO). */
  at: string;
}

const sep = (parts: Array<string | undefined | null>): string =>
  parts.filter((p): p is string => typeof p === 'string' && p.trim().length > 0).join('\n\n');

const ms = (iso: string | undefined): number => {
  const v = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(v) ? v : 0;
};

export function threadDocRef(node: string, threadId: string, head: string): string {
  return `${node}/${threadId}/${head}`;
}

/** The node's own key prefix: every document of its threads starts with it. */
export const threadNodePrefix = (node: string): string => `${node}/`;

/** A request's status in words: the task state names where they mean the same (USER_STATE_LABELS);
 *  a request that is done is Done (a task is Completed). */
const STATUS_WORDS: Record<RequestStatus, string> = {
  needs: USER_STATE_LABELS.needs, fyi: FOR_INFO_LABEL, working: USER_STATE_LABELS.working, done: 'Done',
};

/** A thread's documents, one per request. */
export function threadToDocs(t: OrgThread, node: ThreadNode): Doc[] {
  if (isPointerThread(t) || t.mergedInto || t.movedTo) return [];
  const byId = new Map(t.messages.map((m) => [m.id, m]));
  const requests = requestsOf(t);
  const summary = t.reply?.trim();
  const docs: Doc[] = [];
  // The thread's summary belongs to the request it serves: the newest, unless a reply already says it.
  const summaryOwner = summary && !requests.some((v) => v.replies.some((r) => r.text.trim() === summary))
    ? requests[requests.length - 1]
    : undefined;
  for (const v of requests) {
    const head = v.messageIds[0] ?? 'opener';
    const words = v.messageIds.map((id) => byId.get(id)?.text ?? '').filter(Boolean);
    const replies = v.replies.map((r) => r.text);
    // A first post with no reply for it yet (an older shape): its words are the request's.
    if (head === 'opener' && t.opener && !v.replies.some((r) => r.from === 'opener')) words.push(t.opener.text);
    if (v === summaryOwner) replies.push(summary!);
    const at = [v.at, ...v.replies.map((r) => r.at), v === summaryOwner ? t.replyAt : undefined]
      .reduce<string>((a, b) => (b && ms(b) > ms(a) ? b : a), v.at);
    docs.push(requestDoc(t, node, v, head, words, replies, at));
  }
  if (!requests.length && summary) {
    docs.push(requestDoc(t, node, null, 'thread', [], [summary], t.replyAt ?? t.updatedAt));
  }
  return docs;
}

function requestDoc(t: OrgThread, node: ThreadNode, v: ThreadRequestView | null, head: string, words: string[], replies: string[], at: string): Doc {
  const status = v?.status;
  return {
    kind: THREAD_DOC_KIND,
    ref: threadDocRef(node.taskId, t.id, head),
    title: t.title ?? '',
    summary: sep(words),
    note: sep(replies),
    meta: sep([
      node.title ? `Agent: ${node.title}` : undefined,
      v?.no !== undefined ? `Request #${v.no}` : undefined,
      status ? `Status: ${STATUS_WORDS[status]}` : undefined,
      t.closed ? 'Closed' : undefined,
      // Read back by threadHitOf; words a person would not type, so no query finds every thread by them.
      `wt:${status ?? 'none'}:${t.closed ? 1 : 0}:${v?.no ?? ''}:${at}`,
      THREAD_DOC_FORMAT,
    ]),
    updatedAt: ms(at) || ms(t.updatedAt),
    identifiers: [t.id, ...(v?.messageIds ?? [])],
  };
}

const STATUSES = new Set<string>(['needs', 'fyi', 'working', 'done']);

/** A thread document's hit, read back from its key and meta; null for a key of another shape. */
export function threadHitOf(ref: string, meta: string | undefined): ThreadHit | null {
  const parts = ref.split('/');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return null;
  const [node, threadId, head] = parts;
  const m = /(?:^|\n)wt:([a-z]+):([01]):(\d*):(\S+)/.exec(meta ?? '');
  const status = m && STATUSES.has(m[1]) ? (m[1] as RequestStatus) : undefined;
  const closed = m?.[2] === '1';
  return {
    node,
    threadId,
    ...(m?.[3] ? { req: Number(m[3]) } : {}),
    ...(head !== 'opener' && head !== 'thread' ? { messageId: head } : {}),
    ...(status ? { status } : {}),
    closed,
    done: closed || status === 'done',
    at: m?.[4] ?? '',
  };
}
