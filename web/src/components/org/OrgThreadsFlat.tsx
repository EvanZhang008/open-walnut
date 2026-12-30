/**
 * A node's Threads without groups (OrgThreads with byState off): his open cards, then Pending
 * triage, the snoozed, the ones in progress and the week's closed, each of the last four folded to
 * one line until he opens it (useThreadListFolds.ts). Watching comes first.
 *
 * With every group folding (experiment threads_fold_by_state) his open cards lead, Watching follows
 * them folded, and Pending triage is last, below the rest (thread-group-folds.ts FOLD_ORDER).
 */
import type { ReactNode, RefCallback } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { DisclosureButton } from '@/components/controls';
import { EmptyState } from '@/components/common/EmptyState';
import { quietTitle, waitingWords } from '@/components/approvals/thread-approvals';
import { ThreadsEmpty } from './OrgThreadsByState';
import type { ThreadListFolds } from './useThreadListFolds';
import { feedItems } from './FeedDots';
import type { FeedHold } from './useFeedHold';
import { COVER_LIST_PROPS } from './leave-motion-names';
import { restWords } from './time-for-him';

export function OrgThreadsFlat({ emptyLine, folds, inTime = false, asideHidden = 0, name, card, feed, watching, triage, open, hidden, snoozed, closed, empty, waitingHidden, waitingBelow }: {
  /** The empty line's ref (useThreadsEmptyMark): the pane narrows to it. */
  emptyLine?: RefCallback<HTMLElement>;
  folds: ThreadListFolds;
  /** The Time view: `hidden` is what is not for him (time-for-him.ts). */
  inTime?: boolean;
  /** In the Time view, how many of `hidden` are put aside: its line names them. */
  asideHidden?: number;
  name: string;
  card: (t: OrgThread) => ReactNode;
  /** threads_feed_stable: the cards that wait at their places behind a dot (useFeedHold.ts); the fold lines still count them. */
  feed?: FeedHold | null;
  watching: ReactNode;
  triage: ReactNode;
  /** His open cards, in the order the list holds while he reads (useThreadsHold). */
  open: readonly OrgThread[];
  hidden: readonly OrgThread[];
  snoozed: readonly OrgThread[];
  closed: readonly OrgThread[];
  /** Nothing for him above the folds: no open card, none written now, nothing in Pending triage. */
  empty: boolean;
  waitingHidden: number;
  waitingBelow: number;
}) {
  const { foldsOn } = folds;
  // A list none of whose cards is drawn yet is not drawn (its dot is in the list's layer, FeedDots.tsx).
  const drawn = (l: readonly OrgThread[]) => l.some((t) => !feed?.waiting.has(t.id));
  return (<>
    {!foldsOn && watching}
    {empty && (hidden.length || snoozed.length
      ? <EmptyState size="section" title={quietTitle(waitingBelow)} hint={inTime ? 'Each one below comes back here when there is news.' : `${hidden.length ? `${name} is on the ones below; each` : 'Each snoozed one below'} comes back here when there is news.`} testId="org-threads-empty" />
      : <ThreadsEmpty line={emptyLine} />)}
    {drawn(open) && <ul className="org-thread-list" {...COVER_LIST_PROPS} data-testid="org-thread-list" data-show="open">{feedItems(open, feed, (t) => card(t))}</ul>}
    {foldsOn ? watching : triage}
    {snoozed.length > 0 && (
      <DisclosureButton expanded={folds.snoozed.open} className="org-threads-closed-toggle" data-testid="org-threads-snoozed" onClick={() => folds.snoozed.set(!folds.snoozed.open)}>
        {snoozed.length} snoozed
      </DisclosureButton>
    )}
    {folds.snoozed.open && drawn(snoozed) && <ul className="org-thread-list" {...COVER_LIST_PROPS} data-testid="org-thread-list-snoozed" data-show="snoozed">{feedItems(snoozed, feed, (t) => card(t))}</ul>}
    {hidden.length > 0 && (
      <DisclosureButton expanded={folds.hidden.open} className="org-threads-closed-toggle" data-testid="org-threads-hidden" onClick={() => folds.hidden.set(!folds.hidden.open)}>
        {inTime ? restWords(hidden.length, asideHidden) : <>{hidden.length} in progress, {waitingHidden ? waitingWords(waitingHidden) : 'nothing for you'}</>}
      </DisclosureButton>
    )}
    {folds.hidden.open && drawn(hidden) && <ul className="org-thread-list" {...COVER_LIST_PROPS} data-testid="org-thread-list-hidden" data-show="hidden">{feedItems(hidden, feed, (t) => card(t))}</ul>}
    {closed.length > 0 && (
      <DisclosureButton expanded={folds.closed.open} className="org-threads-closed-toggle" data-testid="org-threads-closed" onClick={() => folds.closed.set(!folds.closed.open)}>
        {closed.length} closed this week
      </DisclosureButton>
    )}
    {folds.closed.open && drawn(closed) && <ul className="org-thread-list" {...COVER_LIST_PROPS} data-testid="org-thread-list-closed" data-show="closed">{feedItems(closed, feed, (t) => card(t))}</ul>}
    {foldsOn && triage}
  </>);
}
