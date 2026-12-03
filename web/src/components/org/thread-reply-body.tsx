/**
 * The body of a card with threads_reply_is_card in force, drawn the same wherever the card is: its
 * unread entries and holding rows (thread-reply-entries.tsx), or else its description, the reply
 * itself, in its box (thread-reply-card.tsx). The node's own cards (OrgThreads.tsx ThreadCard) and a
 * thread of a task below listed here (PoppedThreadCard.tsx) both draw it (review round 2, S9: the
 * popped card drew the raw summary, so one card read two ways). Null when it has neither.
 */
import type { CardEntry, SummaryLine, ThreadExchange } from '@open-walnut/thread-view';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import type { CardLeave } from './useLeaveCard';
import type { OrgThreadsState } from './useOrgThreads';
import { ThreadReplyEntries } from './thread-reply-entries';
import { ThreadReplyDescription } from './thread-reply-card';
import { threadAnswerSource, threadSummarySource } from './thread-text-source';

export function ThreadReplyBody({ t, entries, holding, desc, name, now, state, leave, ackEach, decision }: {
  t: OrgThread; entries: readonly CardEntry<OrgThreadMessage>[]; holding: readonly ThreadExchange<OrgThreadMessage>[];
  /** The card view's summary when it is the description, whole (cardView with the reply option). */
  desc: SummaryLine<OrgThreadMessage> | null;
  name: string; now: number; state: OrgThreadsState; leave: CardLeave;
  /** Each entry with a message to name has its own Acknowledge. */
  ackEach: boolean;
  /** The card waits on his decision. */
  decision: boolean;
}) {
  if (entries.length > 0 || holding.length > 0) {
    return <ThreadReplyEntries t={t} entries={entries} holding={holding} name={name} now={now} state={state} leave={leave} ackEach={ackEach} decision={decision} />;
  }
  if (!desc) return null;
  return (<>
    {/* The reply is the card: the newer of the node's reply and its newest answer, whole, in a box of about 12 lines. */}
    <ThreadReplyDescription text={desc.text} earlier={desc.earlier} source={desc.exchange?.answer ? threadAnswerSource(desc.exchange.answer) : threadSummarySource(t)} />
    {desc.stale && <span className="org-thread-stand-in-note" data-testid="org-thread-summary-stale">Written before your latest message; {name} has not updated it yet</span>}
  </>);
}
