/**
 * What a request's Branch out takes with it (thread-branch-out.ts), and whether it may go: one pure
 * rule the server's write and the retired request view's Branch out key both read, so the screen never
 * offers a Branch out the server refuses. Web-safe: it reads only thread-requests.ts and
 * thread-layers-view.ts.
 */
import { actSettlesDecision, requestsOf, type RequestThread } from './thread-requests.js';
import { PARENT_ID_RE } from './thread-layers-view.js';

/** What isSubThread reads of a thread: its stored parent, and whether it is a merged or moved copy. */
type LayerThread = { id: string; branchOf?: { id?: string } | null; closed?: unknown; movedTo?: unknown; mergedInto?: unknown };

/**
 * The thread hangs under a parent here, by its STORED parent (`branchOf` as written, whoever placed
 * it, whatever threads_layers_auto says the screen draws): a named parent, or a live thread of this
 * node. A sub-thread branches nothing out (one level is stored). The server's refusal
 * (thread-branch-out.ts NESTED_STAYS) and the screen's Branch out keys read this one rule. Pure.
 */
export function isSubThread(threads: readonly LayerThread[], t: Pick<LayerThread, 'branchOf'>): boolean {
  const p = t.branchOf?.id;
  if (!p) return false;
  return PARENT_ID_RE.test(p) || threads.some((x) => x.id === p && !(x.closed && (x.movedTo || x.mergedInto)));
}

type BranchMsg = { id: string; re?: string; reactsTo?: { req: number; reqNode?: string } };

/**
 * The messages a request branched out takes with it, oldest first: every message of the request
 * `messageId` belongs to, his reactions to it, and the requests that follow it up (his words typed
 * under one of its cards, their `re`), theirs too. A message of no request (a thread before numbers)
 * goes alone. `first`: the request is the thread's first (nothing to branch: it is the thread);
 * `asking`: one of them holds a decision still waiting on him (its question lives on the thread). Pure.
 */
export function branchSetOf(t: RequestThread, messageId: string): { ids: string[]; first: boolean; asking: boolean } {
  const msgs = t.messages as unknown as BranchMsg[];
  const reqs = requestsOf(t);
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
  const asking = [...taken].some((r) => r.replies.some((x) => x.kind === 'ask' && !actSettlesDecision(x.acted?.how)));
  return { ids: msgs.filter((m) => going.has(m.id)).map((m) => m.id), first: reqs[0] === start, asking };
}
