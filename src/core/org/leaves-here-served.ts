/**
 * `leavesHere` on every decision the threads routes serve a client that draws it (org-threads-v1.ts shapeAnswer): true while the
 * decision waits and its answer lets something leave this machine, spend, open an access or do what cannot be taken back
 * (user-kind.ts leavesHere, the one judge), or its kind is not known (a letter's, a Board choice's, one asked before it was stored); absent otherwise. The web and the
 * phone draw it and never read the kinds themselves.
 *
 * It stands where that decision's choices do: on the card for the one the thread asks, and on the message (a reply of the first
 * post or of one of his messages) for each, so a second one the thread keeps open says its own. Applied before servedAsking
 * (kept-served.ts), which takes it from the kept message to the card. Never stored. Pure.
 */
import { decisionSettled } from './decision-mark.js';
import type { ThreadReply } from './thread-requests.js';
import { leavesHere } from './user-kind.js';

type Holder = { replies?: ThreadReply[] };
type Card = { state?: string; closed?: unknown; userKind?: unknown; opener?: Holder; messages?: Holder[] };

const waits = (r: ThreadReply): boolean => !!r && r.kind === 'ask' && leavesHere(r.userKind) && !decisionSettled(r);
const marked = (h: Holder): Holder => (Array.isArray(h?.replies) && h.replies.some(waits)
  ? { ...h, replies: h.replies.map((r) => (waits(r) ? { ...r, leavesHere: true as const } : r)) } : h);

/** `t` with the mark on it and on each of its messages whose decision has it; the same object with none. */
export function withLeavesHere<T extends object>(t: T): T {
  const { state, closed, userKind, opener, messages } = t as Card;
  const own = state === 'needs' && !closed && leavesHere(userKind), post = opener && marked(opener);
  const all = Array.isArray(messages) ? messages.map((m) => marked(m)) : messages, moved = !!all?.some((m, i) => m !== messages![i]);
  return own || post !== opener || moved ? { ...t, ...(own ? { leavesHere: true } : {}), ...(post !== opener ? { opener: post } : {}), ...(moved ? { messages: all } : {}) } : t;
}
