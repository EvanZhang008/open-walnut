/**
 * The body of a card with threads_reply_is_card in force, drawn the same wherever the card is: its
 * unread entries and holding rows (thread-reply-entries.tsx), or else its description, the reply
 * itself, in its box (thread-reply-card.tsx). The node's own cards (OrgThreads.tsx ThreadCard) and a
 * thread of a task below listed here (PoppedThreadCard.tsx) both draw it (review round 2, S9: the
 * popped card drew the raw summary, so one card read two ways). Null when it has neither.
 */
import type { CardEntry, SummaryLine, ThreadExchange } from '@open-walnut/thread-view';
import type { Task } from '@open-walnut/core';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import type { CardLeave } from './useLeaveCard';
import { ThreadReplyEntries } from './thread-reply-entries';
import { PreviousSummary } from './thread-previous-summary';
import { RowWords } from './card-live-words';
import type { LiveMark } from './card-live-thread';
import { summarySays, WordsSayContext } from './thread-card-text';
import { splitEarlier } from '../../../../src/core/org/thread-reply-view';
import { threadAnswerSource, threadSummarySource } from './thread-text-source';

export function ThreadReplyBody({ t, entries, holding, desc, name, now, leave, ackEach, cardAck = false, decision, compact, tasks, node }: {
  /** The task that keeps the thread: an entry never names it again (thread-box-head.ts). */
  node?: string;
  t: OrgThread; entries: readonly (CardEntry<OrgThreadMessage> & LiveMark)[]; holding: readonly (ThreadExchange<OrgThreadMessage> & LiveMark)[];
  /** The card view's summary when it is the description, whole (cardView with the reply option). */
  desc: (SummaryLine<OrgThreadMessage> & LiveMark) | null;
  name: string; now: number; leave: CardLeave;
  /** Each entry with a message to name has its own Acknowledge. */
  ackEach: boolean;
  /** The card draws its own Acknowledge (thread-reply-entries.tsx: a row's key is then never the primary one). */
  cardAck?: boolean;
  /** The card waits on his decision. */
  decision: boolean;
  /** Drawn compact (the card above a chat): the newest entry alone (thread-reply-entries.tsx). */
  compact?: { onShowAll: () => void };
  /** The tasks loaded here: a question handed on names who has it by their titles. */
  tasks?: readonly Task[];
}) {
  if (entries.length > 0 || holding.length > 0) {
    return <ThreadReplyEntries t={t} entries={entries} holding={holding} name={name} cardTask={t.owner?.task_id ?? node} now={now} leave={leave} ackEach={ackEach} cardAck={cardAck} decision={decision} tasks={tasks} {...(compact ? { compact } : {})} />;
  }
  if (!desc) return null;
  // A note the older writers left inside the description is its earlier note, folded under it (U3).
  const { head, note } = splitEarlier(desc.text);
  const source = desc.exchange?.answer ? threadAnswerSource(desc.exchange.answer) : threadSummarySource(t);
  return (<>
    {/* The reply is the card: the newer of the node's reply and its newest answer, whole, in a box of about 12 lines. */}
    <WordsSayContext.Provider value={desc.live ? null : summarySays(t, desc)}><RowWords t={t} text={head} source={source} live={!!desc.live} /></WordsSayContext.Provider>
    {desc.stale && <span className="org-thread-stand-in-note" data-testid="org-thread-summary-stale">Written before your latest message; {name} has not updated it yet</span>}
    <PreviousSummary main={head} earlier={desc.earlier ?? note} source={source} now={now} />
  </>);
}
