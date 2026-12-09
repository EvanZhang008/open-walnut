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
import { actSettlesDecision, requestsOf, type RequestThread } from './thread-requests.js';
import { BRANCH_OUT, REPLY_NAME } from './box-ref.js';
import { branchFor, withBranch } from './thread-layers.js';
import type { BranchFrom } from './thread-layers-view.js';
import type { LetterLang } from '../human-inbox/walnut-letters/languages.js';

export { BRANCH_OUT };

/** A send's box replies ask for a branch out. Pure. */
export const asksBranchOut = (replies: readonly string[] | undefined): boolean => !!replies?.includes(BRANCH_OUT);

/** Why a request is not branched out: it opened the thread, so it is the thread itself. */
export const FIRST_REQUEST_STAYS = 'This request opened the thread: it is the thread itself, so it does not branch out. Branch out a later request, or one reply.';

/** Why a request is not branched out while a decision of it waits on him. */
export const DECISION_STAYS = 'A decision of this request still waits on his answer, and it lives on this thread: branch it out once he has answered it.';

type Msg = ThreadMessage & { req?: number; reqNode?: string; reactsTo?: { req: number; reqNode?: string }; re?: string; reReplies?: string[] };

/**
 * The messages a request branched out takes with it, oldest first: every message of the request
 * `messageId` belongs to, his reactions to it, and the requests that follow it up (his words typed
 * under one of its cards, their `re`), theirs too. A message of no request (a thread before numbers)
 * goes alone. `first`: the request is the thread's first (nothing to branch: FIRST_REQUEST_STAYS);
 * `asking`: one of them holds a decision still waiting on him (DECISION_STAYS). Pure.
 */
export function requestMessageIds(t: OrgThread, messageId: string): { ids: string[]; first: boolean; asking: boolean } {
  const msgs = t.messages as Msg[];
  const reqs = requestsOf(t as unknown as RequestThread);
  const start = reqs.find((r) => r.messageIds.includes(messageId));
  if (!start || start.no === undefined) return { ids: msgs.some((m) => m.id === messageId) ? [messageId] : [], first: false, asking: false };
  const going = new Set<string>();
  const todo = [start];
  const taken = new Set<typeof start>();
  while (todo.length) {
    const r = todo.pop()!;
    if (taken.has(r)) continue;
    taken.add(r);
    for (const id of r.messageIds) going.add(id);
    for (const m of msgs) if (m.reactsTo && m.reactsTo.req === r.no && (m.reactsTo.reqNode ?? undefined) === r.node) going.add(m.id);
    // The requests that follow this one up: their first message's box is one of its messages.
    for (const x of reqs) {
      if (taken.has(x) || !x.messageIds.length) continue;
      const head = msgs.find((m) => m.id === x.messageIds[0]);
      if (head?.re && r.messageIds.includes(head.re)) todo.push(x);
    }
  }
  // A decision of it still waiting on him: its question and choices live on the thread's record, so it stays.
  const asking = [...taken].some((r) => r.replies.some((x) => x.kind === 'ask' && !actSettlesDecision(x.acted?.how)));
  return { ids: msgs.filter((m) => going.has(m.id)).map((m) => m.id), first: reqs[0] === start, asking };
}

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
  const split = splitThreadMessage(file, threadId, ids[0]!, by, at, o.newId, o.lang ?? 'en', { keepOpen: true, along: ids.slice(1) });
  const title = branchTitleOf(split.thread);
  let next: ThreadsFile = title ? { ...split.file, threads: split.file.threads.map((x) => (x.id === split.thread.id ? { ...x, title } : x)) } : split.file;
  if (o.hang) next = withBranch(next, split.thread.id, branchFor(next, split.thread.id, { id: threadId, via: 'split', ...(o.from ? { from: o.from } : {}) }, by, at), { by, at });
  const thread = next.threads.find((x) => x.id === split.thread.id) ?? split.thread;
  return { file: next, thread, from: next.threads.find((x) => x.id === threadId) ?? split.from };
}

export type { BranchFrom, ThreadWriter };
