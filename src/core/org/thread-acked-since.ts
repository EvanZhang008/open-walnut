/**
 * What he acknowledged of a merged thread while its words were on another thread, counted when the merge is
 * taken back (thread-unmerge.ts) as it would have counted on that thread alone: each reply he read there is
 * read on the thread's own old marks too (its summary, its first post, the answers: the marks the lists and
 * the counts read), and an answered thread with nothing left for him is closed by his Acknowledge. Without
 * it the thread came back asking him to read what he had read. Pure.
 */
import { ackAnswersOn, owesHim } from './thread-answer-ack.js';
import { leavesUnread } from './thread-press-replies.js';
import { namedRepliesRead } from './thread-requests-ack.js';
import { hisOwnAct, requestsOf, type RequestThread } from './thread-requests.js';
import { cardView } from './thread-view.js';
import type { OrgThread } from './threads-model.js';

/** `t`, a merged thread as it comes back, with what he did on its replies after `since` counted on it. */
export function ackedSince(t: OrgThread, since: string, shared: ReadonlySet<string>): OrgThread {
  const acts = requestsOf(t as unknown as RequestThread).flatMap((r) => r.replies.flatMap((x) => (r.no !== undefined && x.acted && hisOwnAct(x.acted.how) && x.acted.at > since
    ? [{ named: { req: r.no, ...(r.node ? { node: r.node } : {}), name: x.name }, acted: x.acted }] : [])));
  if (!acts.length) return t;
  const at = acts.map((a) => a.acted.at).sort().pop()!;
  const seen = namedRepliesRead(t, acts.map((a) => a.named), shared).flatMap((x) => (x.seen ? [x.seen] : []));
  const read = seen.length ? ackAnswersOn(t, seen, at, shared) : null;
  const next: OrgThread = read?.ok ? { ...t, messages: read.messages, ...(read.entriesRead ? { entriesRead: read.entriesRead } : {}) } : t;
  // Words of his that read a reply end no card: only his Acknowledge, or his close of the card it was on, does.
  const press = acts.filter((a) => a.acted.how === 'ack' || a.acted.how === 'close').pop();
  if (!press || next.state !== 'answered' || next.closed) return next;
  const card = cardView(next, shared, { reply: true });
  if (card.entries?.length || owesHim(card) || leavesUnread(next, [])) return next;
  const { snoozed: _s, ...rest } = next;
  return { ...rest, closed: { how: 'acked', at, by: 'human' } };
}
