/**
 * Pending triage, the group after the cards for him and before In progress (thread-triage.ts; 2026-12-03,
 * the user: "should be after the need before inprogress"): the threads his chat messages
 * opened that the agent has not placed yet, his Acknowledge the AI has not placed, a merged record's
 * minute. Folded to one line with its count, like In progress, until he opens it (2026-12-02, the
 * user, on a Pending triage of five: "this need ot auto collpes also"); whether he opened it is kept
 * (OrgThreads). In Threads only his messages Walnut has not filed yet (`pending`) stand above that
 * line the moment he sends, never inside the fold (2026-12-01: "when i type a chat, it shoud
 * immediately show up"); once filed, the thread goes in and the count says so.
 */
import type { ReactNode } from 'react';
import { DisclosureButton } from '@/components/controls';
import { TRIAGE_LABEL } from './thread-triage';

export function ThreadTriageGroup({ count, pending, open, onOpen, children }: {
  count: number;
  pending?: ReactNode;
  open: boolean;
  onOpen: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <section className="org-thread-group" data-testid="org-thread-group" data-group="triage" data-open={open ? 'true' : 'false'}>
      {pending && <ul className="org-thread-list" data-testid="org-thread-list" data-show="triage-pending">{pending}</ul>}
      {count > 0 && (
        <DisclosureButton
          block expanded={open} className="org-thread-group-fold" data-testid="org-thread-group-head" onClick={() => onOpen(!open)}
          trailing={<span className="org-thread-group-count" data-testid="org-thread-group-count">{count}</span>}
        >
          <span className="org-thread-group-label">{TRIAGE_LABEL}</span>
        </DisclosureButton>
      )}
      {open && count > 0 && <ul className="org-thread-list" data-testid="org-thread-list" data-show="triage">{children}</ul>}
    </section>
  );
}
