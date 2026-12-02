/**
 * One branch as a row of its parent card (experiment threads_layers): its group's dot, its title in
 * bold and its latest line in grey under it, as the design the user chose draws it, and its time.
 * A click opens it in place as its own card (ThreadParentCard). A branch waiting on him says so and
 * its Go there jumps to its own card in Needs you (rule 5); one that moved to another lead's list says whose
 * (rule 9) and has nothing to open here.
 */
import { cardView } from '@open-walnut/thread-view';
import type { LayerRow } from '@open-walnut/thread-groups';
import type { OrgThread } from '@/api/org-threads';
import { fullTime, timeAgo } from '@/utils/time';
import { GROUP_DOT } from './thread-badge';
import { askThreadFocus } from './thread-focus';
import { DisclosureButton } from '@/components/controls';
import type { OrgThreadsState } from './useOrgThreads';
import { useLeftNow } from './useLeaveCard';

/** The card's latest line as one plain line: the node's summary, else Walnut's stand-in (thread-view.ts cardView). Pure. */
export function latestLine(t: OrgThread): string {
  const text = cardView(t).summary.text ?? '';
  return text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<[^>]+>/g, ' ').replace(/[*_`#>~]+/g, '').replace(/\s+/g, ' ').trim();
}

export function ThreadBranchRow({ row, now, node, state, cardId, isNew = false, onOpen }: {
  row: LayerRow<OrgThread>; now: number; node: string | undefined;
  /** The list's threads and the parent card's id: a row Acknowledge all took leaves in the frame of the click (useLeaveCard.ts). */
  state: OrgThreadsState; cardId: string;
  /** It arrived since he last unfolded the card: a quiet New beside its title. */
  isNew?: boolean;
  onOpen: (id: string) => void;
}) {
  const t = row.thread;
  const left = useLeftNow(state, t.id, cardId);
  const moved = row.kind === 'moved';
  const needs = row.kind === 'needs';
  const dot = moved ? 'var(--fg-muted, #86868B)' : GROUP_DOT[row.group as keyof typeof GROUP_DOT] ?? 'var(--fg-muted, #86868B)';
  const line = needs || moved ? '' : latestLine(t);
  const words = (
    <span className="org-thread-branch-words">
      <span className="org-thread-branch-title" data-testid="org-thread-branch-title">
        {t.title}
        {isNew && <span className="badge org-thread-branch-new" data-testid="org-thread-branch-new">New</span>}
      </span>
      {needs && (
        <span className="org-thread-branch-where">
          <span className="badge badge-error" data-testid="org-thread-branch-needs">In Needs you</span>
          {node && <button type="button" className="btn btn-sm btn-link btn-link-inline" data-testid="org-thread-branch-go" title="It waits on you: show its card in Needs you" onClick={() => askThreadFocus(node, t.id)}>Go there</button>}
        </span>
      )}
      {moved && <span className="badge org-thread-branch-where" data-testid="org-thread-branch-moved">{`In ${t.movedTo?.title ?? 'another lead'}'s list`}</span>}
      {line && <span className="org-thread-branch-line" data-testid="org-thread-branch-line">{line}</span>}
    </span>
  );
  const dotMark = <i className="org-thread-branch-dot" style={{ background: dot }} aria-hidden="true" />;
  const time = <span className="org-thread-branch-time" title={fullTime(t.updatedAt)}>{timeAgo(t.updatedAt, { now })}</span>;
  if (left) return null;
  return (
    <li className={`org-thread-branch is-${row.kind}`} data-testid="org-thread-branch" data-thread-id={t.id} data-kind={row.kind} data-group={row.group}>
      {needs || moved
        ? <div className="org-thread-branch-row is-still">{dotMark}{words}{time}</div>
        : (
          // A disclosure: the row opens the branch in place as its own card (ThreadParentCard).
          <DisclosureButton block expanded={false} className="org-thread-branch-row" data-testid="org-thread-branch-open" title="Open it here as its own card" onClick={() => onOpen(t.id)} trailing={time}>
            {dotMark}{words}
          </DisclosureButton>
        )}
    </li>
  );
}
