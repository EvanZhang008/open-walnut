/**
 * Pending triage, the group after the cards for him and before In progress (thread-triage.ts; 2026-12-03,
 * the user: "should be after the need before inprogress"): the threads his chat messages
 * opened that the agent has not placed yet, his Acknowledge the AI has not placed, a merged record's
 * minute. Folded to one line with its count, like In progress, until he opens it (2026-12-02, the
 * user, on a Pending triage of five: "this need ot auto collpes also"); whether he opened it is kept
 * (OrgThreads). In Threads only his messages Walnut has not filed yet (`pending`) stand above that
 * line the moment he sends, never inside the fold (2026-12-01: "when i type a chat, it shoud
 * immediately show up"); once filed, the thread goes in and the count says so.
 *
 * With every group folding (experiment threads_fold_by_state, `inside`) it is the last group, and
 * his unfiled messages are inside its fold too: its head counts them with the threads, so a folded
 * Pending triage still says it is not empty. A message he sends opens it for that visit, his card in
 * view (useThreadListFolds.ts); his kept choice stays as it was.
 */
import type { ReactNode } from 'react';
import { TRIAGE_LABEL } from './thread-triage';
import { ThreadGroupHead } from './ThreadGroupHead';
import { COVER_LIST_PROPS } from './leave-motion-names';

export function ThreadTriageGroup({ count, cards, pending, open, onOpen, inside, children }: {
  count: number;
  /** The thread cards it holds, so its head leaves the greyed ones out of its count (ThreadGroupHead GroupCount). */
  cards?: readonly { id: string }[];
  pending?: ReactNode;
  open: boolean;
  onOpen: (open: boolean) => void;
  /** Every group folds (threads_fold_by_state): how many unfiled messages `pending` holds, drawn inside the fold, and whether the folded head carries the unread dot. */
  inside?: { pending: number; news: boolean };
  children: ReactNode;
}) {
  const total = count + (inside?.pending ?? 0);
  const pendingList = pending && <ul className="org-thread-list" {...COVER_LIST_PROPS} data-testid="org-thread-list" data-show="triage-pending">{pending}</ul>;
  return (
    <section className="org-thread-group" data-testid="org-thread-group" data-group="triage" data-open={open ? 'true' : 'false'}>
      {!inside && pendingList}
      {(inside ? total : count) > 0 && (
        <ThreadGroupHead open={open} count={total} cards={cards} news={inside?.news ?? false} onClick={() => onOpen(!open)}>
          <span className="org-thread-group-label">{TRIAGE_LABEL}</span>
        </ThreadGroupHead>
      )}
      {open && count > 0 && <ul className="org-thread-list" {...COVER_LIST_PROPS} data-testid="org-thread-list" data-show="triage">{children}</ul>}
      {/* Inside the fold, his newest words last, nearest the box he typed them in. */}
      {inside && open && pendingList}
    </section>
  );
}
