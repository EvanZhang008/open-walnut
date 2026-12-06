/**
 * The head of a Threads group that folds: one line with its word, its count and, while folded with
 * something for him in it (thread-group-folds.ts groupHasNews), the one unread dot every list uses
 * (.task-unread-dot; UI rule 17: one plain dot, never a number or a word). Every folding head of the
 * list is this one: the state groups (OrgThreadsByState), Watching (OrgThreadsWatching) and Pending
 * triage (ThreadTriageGroup). With nothing new it draws exactly the head those three drew before.
 */
import type { MouseEvent, ReactNode } from 'react';
import { DisclosureButton } from '@/components/controls';

export const GROUP_NEWS_LABEL = 'Something here is new for you';

export function ThreadGroupHead({ open, count, news = false, onClick, children }: {
  open: boolean;
  count: number;
  /** Folded with something for him in it: the unread dot after the count. */
  news?: boolean;
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
}) {
  const trailing = (<>
    <span className="org-thread-group-count" data-testid="org-thread-group-count">{count}</span>
    {news && !open && <i className="task-unread-dot org-thread-group-unread" role="img" aria-label={GROUP_NEWS_LABEL} title={GROUP_NEWS_LABEL} data-testid="org-thread-group-unread" />}
  </>);
  return (
    <DisclosureButton block expanded={open} trailing={trailing} className="org-thread-group-fold" data-testid="org-thread-group-head" onClick={onClick}>
      {children}
    </DisclosureButton>
  );
}
