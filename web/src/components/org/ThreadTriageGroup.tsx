/**
 * Pending triage, the first group of his Threads (thread-triage.ts): the threads his chat messages
 * opened that the agent has not placed yet, and in Threads only his messages Walnut has not filed
 * yet (`pending`, drawn the moment he sends). Drawn like Needs you and Done: always open, a head
 * with its word and count (OrgThreadsByState), its cards under it.
 */
import type { ReactNode } from 'react';
import { TRIAGE_LABEL } from './thread-triage';

export function ThreadTriageGroup({ count, pending, children }: { count: number; pending?: ReactNode; children: ReactNode }) {
  return (
    <section className="org-thread-group" data-testid="org-thread-group" data-group="triage" data-open="true">
      <h3 className="org-thread-group-head" data-testid="org-thread-group-head" tabIndex={-1}>
        <span className="org-thread-group-label">{TRIAGE_LABEL}</span>
        <span className="org-thread-group-count" data-testid="org-thread-group-count">{count + (pending ? countOf(pending) : 0)}</span>
      </h3>
      <ul className="org-thread-list" data-testid="org-thread-list" data-show="triage">{pending}{children}</ul>
    </section>
  );
}

const countOf = (n: ReactNode): number => (Array.isArray(n) ? n.filter(Boolean).length : n ? 1 : 0);
