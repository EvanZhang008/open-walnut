/**
 * Branch out (the new Threads screen, experiment threads_request_view, with threads_layers on): a
 * point of a thread becomes a sub-thread hanging under it (the design he approved on 2026-12-08:
 * "a point, a request or one reply, can become its own sub-thread"). Two ways, both through the
 * writes that already exist, so a session does each the same way (every human action is an agent
 * action):
 *
 * - **A request** (not the thread's first: that one is the thread): the split door with `request`
 *   (POST .../threads/:thread/split, op thread_split). Every message of the request goes, with his
 *   reactions to it and the requests that follow it up, into one new thread that hangs under the old
 *   one (`via` split, thread-layers.ts splitBranch). Numbers and reply names never change.
 * - **One reply**: his words typed in that card's Branch out field are sent as a Reply on the card
 *   whose box also names BRANCH_OUT. They are filed as every Reply (the card's reply read, his words a
 *   new request of the thread), then that new request goes into a sub-thread of its own in a second
 *   write, recording where it started (`branchOf.from`: the request's number and the reply's name).
 *   The node is told the sub-thread as his words' thread (thread-capture.ts plans both writes). A
 *   server or hop that does not know BRANCH_OUT reads it as a reply name no reply holds: his words
 *   stay a Reply in the thread, nothing lost.
 *
 * Pure (the switch is passed in).
 */
import { splitThreadMessage, ThreadError, type OrgThread, type ThreadMessage, type ThreadsFile, type ThreadWriter } from './threads-model.js';
import { requestsOf, type RequestThread } from './thread-requests.js';
import { branchSetOf } from './thread-branch-set.js';
import { BRANCH_OUT, REPLY_NAME } from './box-ref.js';
import { branchFor, withBranch } from './thread-layers.js';
import { PARENT_ID_RE, type BranchFrom } from './thread-layers-view.js';
import type { LetterLang } from '../human-inbox/walnut-letters/languages.js';

export { BRANCH_OUT };

/** A send's box replies ask for a branch out. Pure. */
export const asksBranchOut = (replies: readonly string[] | undefined): boolean => !!replies?.includes(BRANCH_OUT);

/** Why a request is not branched out: it opened the thread, so it is the thread itself. */
export const FIRST_REQUEST_STAYS = 'This request opened the thread: it is the thread itself, so it does not branch out. Branch out a later request, or one reply.';

/** Why nothing branches out of a sub-thread: one level is stored, so it would hang on the root, not under it. */
export const NESTED_STAYS = 'This thread is a sub-thread already: one level of sub-threads is kept, so nothing branches out of it. Branch out from its parent instead.';

/** Why a request is not branched out while a decision of it waits on him. */
export const DECISION_STAYS = 'A decision of this request still waits on his answer, and it lives on this thread: branch it out once he has answered it.';

type Msg = ThreadMessage & { req?: number; reqNode?: string; reactsTo?: { req: number; reqNode?: string }; re?: string; reReplies?: string[] };

/** The messages a request's Branch out takes, and whether it may go (thread-branch-set.ts, the rule the screen reads too). Pure. */
export const requestMessageIds = (t: OrgThread, messageId: string) => branchSetOf(t as unknown as RequestThread, messageId);

/**
 * Where a sub-thread branched out from one reply started: the request whose box his words were typed
 * in (`re`) and the card's reply name beside BRANCH_OUT. Null when the box names no numbered request. Pure.
 */
export function branchFromOf(t: OrgThread, m: Pick<Msg, 're' | 'reReplies'>): BranchFrom | null {
  if (!m.re) return null;
  const r = requestsOf(t as unknown as RequestThread).find((x) => (m.re === 'opener' ? !x.messageIds.length : x.messageIds.includes(m.re!)));
  if (!r || r.no === undefined) return null;
  const name = m.reReplies?.find((n) => n !== BRANCH_OUT && REPLY_NAME.test(n));
  return { req: r.no, ...(name ? { name } : {}) };
}

/** A sub-thread's title: the readable title of its first request when one is stored, else the split's own. */
export function branchTitleOf(t: OrgThread): string | undefined {
  const head = t.messages[0] as Msg & { readable?: { title?: string } } | undefined;
  const title = head?.readable?.title?.trim();
  return title || undefined;
}

/** The message his branch-out words were filed as, by the filing's result, or null. Pure. */
export function filedBranchOut(file: Pick<ThreadsFile, 'threads'>, threadId: string, messageId: string): { t: OrgThread; m: Msg } | null {
  const t = file.threads.find((x) => x.id === threadId);
  const m = t?.messages.find((x) => x.id === messageId) as Msg | undefined;
  return t && m ? { t, m } : null;
}

/**
 * The thread hangs under a parent here (a named parent, or a live thread of this node): a sub-thread,
 * which branches nothing out (the screen offers no Branch out there either). Pure.
 */
export function isSubThread(file: Pick<ThreadsFile, 'threads'>, t: OrgThread): boolean {
  const p = t.branchOf?.id;
  if (!p) return false;
  return PARENT_ID_RE.test(p) || file.threads.some((x) => x.id === p && !(x.closed && (x.movedTo || x.mergedInto)));
}

export interface BranchOutOptions {
  /** The new thread's id, chosen ahead (the node is told it before the write: thread-capture.ts). */
  newId?: string;
  /** Where in the source it started (one reply's Branch out): kept on its parent (ThreadBranchOf.from). */
  from?: BranchFrom;
  /** Hang it under the source (threads_layers on, as last read); off, the request is only its own thread. */
  hang: boolean;
  lang?: LetterLang;
}

/**
 * The request `messageId` belongs to, branched out: its messages, reactions and follow-ups (requestMessageIds)
 * in one new thread, the source kept open whatever is left on it (a parent is a real thread), the new
 * one under the source (`via` split, `from` when given). Refused: a request that opened its thread
 * (409 first_request), a message not on it (404). Throws ThreadError, or LayerRefusal from the parent's
 * write (thread-layers.ts withLayerErrors). Pure.
 */
export function branchOutRequest(file: ThreadsFile, threadId: string, messageId: string, by: ThreadWriter, at: string, o: BranchOutOptions): { file: ThreadsFile; thread: OrgThread; from: OrgThread } {
  const t = file.threads.find((x) => x.id === threadId);
  if (!t) throw new ThreadError('no_thread', 404, `No thread ${threadId} on this node.`);
  const { ids, first, asking } = requestMessageIds(t, messageId);
  if (!ids.length) throw new ThreadError('no_message', 404, `No message ${messageId} in thread ${threadId}.`);
  if (first) throw new ThreadError('first_request', 409, FIRST_REQUEST_STAYS);
  if (asking) throw new ThreadError('bad_input', 409, DECISION_STAYS);
  if (o.hang && isSubThread(file, t)) throw new ThreadError('bad_input', 409, NESTED_STAYS);
  const split = splitThreadMessage(file, threadId, ids[0]!, by, at, o.newId, o.lang ?? 'en', { keepOpen: true, along: ids.slice(1) });
  const title = branchTitleOf(split.thread);
  let next: ThreadsFile = title ? { ...split.file, threads: split.file.threads.map((x) => (x.id === split.thread.id ? { ...x, title } : x)) } : split.file;
  if (o.hang) next = withBranch(next, split.thread.id, branchFor(next, split.thread.id, { id: threadId, via: 'split', ...(o.from ? { from: o.from } : {}) }, by, at), { by, at });
  const thread = next.threads.find((x) => x.id === split.thread.id) ?? split.thread;
  return { file: next, thread, from: next.threads.find((x) => x.id === threadId) ?? split.from };
}

export type { BranchFrom, ThreadWriter };
