/**
 * Threads -> search documents (experiment threads_search), and a hit back to what a client needs.
 *
 * One document per REQUEST of a thread (thread-requests.ts requestsOf, which reads a numbered thread
 * and an old one written before numbers the same way): his words in the summary column, every reply
 * under it in the note, the thread's title in the title column, and in meta the agent that keeps
 * the thread, the request's number and its status. A thread holding no request (a node's own thread
 * with only its summary) is one thread-level document. A merged or moved thread's pointer holds no
 * conversation and has no document: its requests are documents of the thread that holds them now.
 * Each thread merged into this one is a document under the title it had (OrgThread.wasBy), which
 * opens this thread: he looks for a matter by the title he read, and the merge took it off the card.
 *
 * The key (`ref`) is `<node>/<thread>/<head>`, the head being the request's first message id or
 * `opener` (the node's first post), `thread`, or `was-<id>` for the title of a merged thread. A merge, move or split re-keys a request: the
 * node's sync (thread-index.ts) writes the node's documents and removes every other of its keys.
 *
 * Pure: no store, no index.
 */
import type { Doc } from '../../lib/hybrid-search/index.js';
import { isPointerThread, requestsOf, type RequestStatus, type ThreadRequestView } from '../org/thread-requests.js';
import type { OrgThread } from '../org/threads-model.js';
import { STATUS5_WORDS } from '../org/thread-status5.js';
import { wordingsOf } from '../org/ask-wordings.js';
import { cardSays } from '../org/thread-said.js';

export const THREAD_DOC_KIND = 'thread';
/** The head of a document that is a merged thread's title (threadDocRef). */
const MERGED_HEAD = 'was-';
const MERGED_INTO = 'Merged into "';
/** A merged title's hit says where the thread went, whole: a snippet cut around the matched title loses it. */
export const mergedSnippet = (text: string): string => text.slice(Math.max(0, text.lastIndexOf(MERGED_INTO))).trim();
/**
 * The prefix of a thread doc's machine record, the one meta token threadHitOf reads back. Letters
 * only: change its last letter when the document shape changes (it salts every thread doc's content
 * hash). Was the separate `tv2` word.
 */
const THREAD_DOC_FORMAT = 'wtc';

/**
 * The machine fields (status, closed, request number, time) as ONE token no query matches: the
 * index's full text holds meta, and its tokenizer splits on punctuation and at letter and digit
 * boundaries, so `wt:done:0:57:2026-12-08T...` matched every query with a year, a month or a small
 * number. Digits are written as the letters a to j and fields are joined by z (no status word holds
 * a z), so the token is one run of lowercase letters: the tokenizer splits it nowhere.
 */
const DIGIT_LETTERS = 'abcdefghij';
const asLetters = (digits: string): string => digits.replace(/\d/g, (d) => DIGIT_LETTERS[Number(d)]!);
const asDigits = (letters: string): string => letters.replace(/[a-j]/g, (c) => String(DIGIT_LETTERS.indexOf(c)));

function machineRecord(status: string, closed: boolean, no: number | undefined, at: string): string {
  const atMs = ms(at);
  return [THREAD_DOC_FORMAT, status, closed ? 'b' : 'a', asLetters(no === undefined ? '' : String(no)), asLetters(atMs ? String(atMs) : '')].join('z');
}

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
  /** The hit is the title a thread merged into this one had: that thread's id. */
  mergedId?: string;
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

/** What a thread's document is found by for a task that does its work; no id a person types. */
export const threadWorkToken = (taskId: string): string => `work:${taskId}`;

export function threadDocRef(node: string, threadId: string, head: string): string {
  return `${node}/${threadId}/${head}`;
}

/** The node's own key prefix: every document of its threads starts with it. */
export const threadNodePrefix = (node: string): string => `${node}/`;

/** The most items a thread scope may name (a view's node and the threads of tasks below it it lists). */
export const THREAD_SCOPE_MAX = 200;
/** One scope item: a node id, or `<node>/<thread>`. Ids are word characters, dots, colons and dashes. */
const SCOPE_ITEM = /^[\w.:-]{1,128}(?:\/[\w.:-]{1,128})?$/;

/**
 * The thread scope of a search (one agent's Threads view, `within=` on /api/search), read from its
 * comma-separated text: null when absent, an error when an item is not a node or `<node>/<thread>`.
 */
export function parseThreadScope(raw: unknown): { items: string[] } | { error: string } | null {
  if (raw === undefined) return null;
  if (typeof raw !== 'string') return { error: 'within must be one comma-separated list' };
  const items = [...new Set(raw.split(',').map((s) => s.trim()).filter(Boolean))];
  if (items.length === 0) return { error: 'within names no node' };
  if (items.length > THREAD_SCOPE_MAX) return { error: `within names more than ${THREAD_SCOPE_MAX} items` };
  const bad = items.find((s) => !SCOPE_ITEM.test(s));
  if (bad !== undefined) return { error: `within: not a node or node/thread: ${bad.slice(0, 64)}` };
  return { items };
}

/** The document key prefixes of a scope: a node's every thread, or one thread's every request. */
export function threadScopePrefixes(items: readonly string[]): string[] {
  return items.map((s) => `${s}/`);
}

/** A request's status in the words of its card (STATUS5_WORDS). */
const STATUS_WORDS: Record<RequestStatus, string> = {
  needs: STATUS5_WORDS.decide, fyi: STATUS5_WORDS.read, working: STATUS5_WORDS.wip, done: STATUS5_WORDS.done,
};

/** A thread's documents, one per request. */
export function threadToDocs(t: OrgThread, node: ThreadNode): Doc[] {
  if (isPointerThread(t) || t.mergedInto || t.movedTo) return [];
  const byId = new Map(t.messages.map((m) => [m.id, m]));
  const requests = requestsOf(t);
  const says = cardSays(t), summary = says?.text.trim();
  const docs: Doc[] = [];
  // The thread's summary belongs to the request it serves: the newest, unless a reply already says it.
  const summaryOwner = summary && !requests.some((v) => v.replies.some((r) => r.text.trim() === summary))
    ? requests[requests.length - 1]
    : undefined;
  for (const v of requests) {
    const head = v.messageIds[0] ?? 'opener';
    const words = v.messageIds.map((id) => byId.get(id)?.text ?? '').filter(Boolean);
    const replies = v.replies.flatMap((r) => [r.text, ...wordingsOf(r)]);
    // A first post with no reply for it yet (an older shape): its words are the request's.
    if (head === 'opener' && t.opener && !v.replies.some((r) => r.from === 'opener' || r.text.trim() === t.opener!.text.trim())) words.push(t.opener.text);
    if (v === summaryOwner) replies.push(summary!);
    const at = [v.at, ...v.replies.map((r) => r.at), v === summaryOwner ? says?.at : undefined]
      .reduce<string>((a, b) => (b && ms(b) > ms(a) ? b : a), v.at);
    docs.push(requestDoc(t, node, v, head, words, replies, at, v === requests[requests.length - 1]));
  }
  if (!requests.length && summary) {
    docs.push(requestDoc(t, node, null, 'thread', [], [summary], t.replyAt ?? t.updatedAt, true));
  }
  for (const [id, was] of Object.entries(t.wasBy ?? {})) if (was.title?.trim() && was.title.trim() !== t.title?.trim()) docs.push(mergedTitleDoc(t, node, id, was.title, was.at));
  return docs;
}

/** The title of a thread merged into `t`, found by it: the hit reads that title, says where it went and opens `t`. */
function mergedTitleDoc(t: OrgThread, node: ThreadNode, id: string, title: string, at: string): Doc {
  return {
    kind: THREAD_DOC_KIND,
    ref: threadDocRef(node.taskId, t.id, `${MERGED_HEAD}${id}`),
    title,
    summary: '',
    note: `${MERGED_INTO}${t.title ?? ''}"`,
    meta: sep([node.title ? `Agent: ${node.title}` : undefined, t.closed ? 'Closed' : undefined, machineRecord('none', !!t.closed, undefined, at)]),
    updatedAt: ms(at) || ms(t.updatedAt),
    identifiers: [id],
  };
}

function requestDoc(t: OrgThread, node: ThreadNode, v: ThreadRequestView | null, head: string, words: string[], replies: string[], at: string, last: boolean): Doc {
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
      // Read back by threadHitOf; one token a person would not type, so no query finds every thread by it.
      machineRecord(status ?? 'none', !!t.closed, v?.no, at),
    ]),
    updatedAt: ms(at) || ms(t.updatedAt),
    // On its newest request: the links it holds itself and the tasks that do its work, for who made a link (link-tags-apply.ts).
    identifiers: [t.id, ...(v?.messageIds ?? []), ...(last ? [...(t.artifacts ?? []).map((a) => a.ref), ...(t.tasks ?? []).map(threadWorkToken)] : [])],
  };
}

const STATUSES = new Set<string>(['needs', 'fyi', 'working', 'done']);

/** A thread document's hit, read back from its key and meta; null for a key of another shape. */
export function threadHitOf(ref: string, meta: string | undefined): ThreadHit | null {
  const parts = ref.split('/');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return null;
  const [node, threadId, head] = parts;
  const m = new RegExp(`(?:^|\\n)${THREAD_DOC_FORMAT}z([a-y]+)z([ab])z([a-j]*)z([a-j]*)(?:\\n|$)`).exec(meta ?? '');
  const status = m && STATUSES.has(m[1]) ? (m[1] as RequestStatus) : undefined;
  const closed = m?.[2] === 'b';
  const atMs = m?.[4] ? Number(asDigits(m[4])) : NaN;
  return {
    node,
    threadId,
    ...(m?.[3] ? { req: Number(asDigits(m[3])) } : {}),
    ...(head !== 'opener' && head !== 'thread' && !head.startsWith(MERGED_HEAD) ? { messageId: head } : {}),
    ...(head.startsWith(MERGED_HEAD) ? { mergedId: head.slice(MERGED_HEAD.length) } : {}),
    ...(status ? { status } : {}),
    closed,
    done: closed || status === 'done',
    at: Number.isFinite(atMs) ? new Date(atMs).toISOString() : '',
  };
}
