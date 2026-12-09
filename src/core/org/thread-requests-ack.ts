/**
 * His Acknowledge of replies by name (`ack_replies`, the new Threads screen: threads_request_view) is
 * ONE act: it marks the replies in the request layer (thread-requests-write.ts actOnNamed) AND the old
 * read marks of the same words (`ack_answers`: a message's read mark, the node's entries read), which
 * the phone app, the counts and the tab dots read. Without the second, the new screen said Done while
 * every other view still showed the answer unread.
 *
 * namedRepliesSeen maps each named reply to the entry of the old card that holds its words, when that
 * entry is unread now: an answer to the message of his it answers, a first post to `opener`, a summary
 * to `description`. A decision is never read by an Acknowledge, and a reply whose old entry is read
 * already (or was written over since) adds nothing. Pure.
 */
import type { OrgThread } from './threads-model.js';
import { requestsOf, type RequestThread } from './thread-requests.js';
import { ackAnswerOn, type AckSeen } from './thread-answer-ack.js';
import { cardView } from './thread-view.js';
import type { NamedReply } from './thread-requests-write.js';

export function namedRepliesSeen(t: OrgThread, named: readonly NamedReply[], shared?: ReadonlySet<string>): Array<Required<AckSeen>> {
  const requests = requestsOf(t as unknown as RequestThread);
  let entries: ReturnType<typeof cardView>['entries'] | null = null;
  const entry = (kind: 'opener' | 'description', at?: string) =>
    (entries ??= cardView(t, shared, { reply: true }).entries ?? []).find((e) => e.kind === kind && (at === undefined || e.at === at));
  const out: Array<Required<AckSeen>> = [];
  const add = (s: Required<AckSeen>) => { if (!out.some((x) => x.id === s.id)) out.push(s); };
  for (const n of named) {
    const r = requests.find((q) => q.no === n.req && (q.node ?? undefined) === (n.node ?? undefined));
    const x = r?.replies.find((y) => y.name === n.name);
    if (!r || !x || x.kind === 'ask') continue;
    if (x.from === 'opener') { const e = entry('opener'); if (e) add({ id: 'opener', at: e.at }); continue; }
    if (x.from === 'summary') { const e = entry('description', x.at); if (e) add({ id: 'description', at: e.at }); continue; }
    if (x.from !== 'answer') continue;
    const mine = new Set(r.messageIds);
    const m = t.messages.find((y) => mine.has(y.id) && y.answer?.at === x.at);
    if (m && ackAnswerOn(t, m.id, x.at, shared, x.at).ok) add({ id: m.id, at: x.at });
  }
  return out;
}
