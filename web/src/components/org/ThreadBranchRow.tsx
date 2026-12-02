/**
 * One branch as a row of its parent card (experiment threads_layers): its group's dot, its title in
 * bold and its latest line in grey under it, as the design the user chose draws it, and its time.
 * A click opens it in place as its own card (ThreadParentCard). A branch waiting on him says so and
 * its Open in Needs you jumps to its own card in Needs you (rule 5); one that moved to another lead's list says whose
 * (rule 9) and has nothing to open here. One Walnut put there by itself (`via` walnut, experiment
 * threads_layers_auto) says so in grey under it, with a one-click Take out on the row itself: one
 * click undoes Walnut's guess, with the same Undo toast as the card menu's (useThreadLayerMove.ts),
 * and Walnut never places that thread again.
 */
import { cardView } from '@open-walnut/thread-view';
import type { LayerRow } from '@open-walnut/thread-groups';
import type { OrgThread } from '@/api/org-threads';
import { fullTime, timeAgo } from '@/utils/time';
import { GROUP_DOT, threadBadge } from './thread-badge';
import { askThreadFocus } from './thread-focus';
import { DisclosureButton } from '@/components/controls';
import type { OrgThreadsState } from './useOrgThreads';
import { useLeftNow } from './useLeaveCard';
import { useThreadLayerMove } from './useThreadLayerMove';

/** The card's latest line as one plain line: the node's summary, else Walnut's stand-in (thread-view.ts cardView). Pure. */
export function latestLine(t: OrgThread): string {
  const text = cardView(t).summary.text ?? '';
  return text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<[^>]+>/g, ' ').replace(/[*_`#>~]+/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * A row's dot, by its kind in every layout, never by the list it is in (2026-12-02 review: a row
 * waiting on him turned grey in the flat layout): waiting on him the Needs you red, with a result the
 * To review grey, in progress its own card's dot (threadBadge, the one rule), moved on grey. Pure.
 */
export function branchDot(row: Pick<LayerRow<OrgThread>, 'kind' | 'thread'>, now: number): string {
  if (row.kind === 'needs') return GROUP_DOT.needs;
  if (row.kind === 'result') return GROUP_DOT.read;
  if (row.kind === 'progress') return threadBadge(row.thread, true, now).dot;
  return GROUP_DOT.done;
}

/** Walnut put it under its parent by itself (its reading of the meaning), so the row offers to take it out. Pure. */
export const placedByWalnut = (t: Pick<OrgThread, 'branchOf'>): boolean => t.branchOf?.via === 'walnut';

export function ThreadBranchRow({ row, now, node, state, cardId, parentTitle, isNew = false, onOpen }: {
  row: LayerRow<OrgThread>; now: number; node: string | undefined;
  /** The parent card's title: the Take out toast names it. */
  parentTitle?: string;
  /** The list's threads and the parent card's id: a row Acknowledge all took leaves in the frame of the click (useLeaveCard.ts). */
  state: OrgThreadsState; cardId: string;
  /** It arrived since he last unfolded the card: a quiet New beside its title. */
  isNew?: boolean;
  onOpen: (id: string) => void;
}) {
  const t = row.thread;
  const left = useLeftNow(state, t.id, cardId);
  const move = useThreadLayerMove(state);
  const moved = row.kind === 'moved';
  const needs = row.kind === 'needs';
  const dot = branchDot(row, now);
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
          {node && <button type="button" className="btn btn-sm btn-link btn-link-inline" data-testid="org-thread-branch-go" title="It waits on you: show its card in Needs you" onClick={() => askThreadFocus(node, t.id)}>Open in Needs you</button>}
        </span>
      )}
      {moved && <span className="badge org-thread-branch-where" data-testid="org-thread-branch-moved"><span>{`In ${t.movedTo?.title ?? 'another lead'}'s list`}</span></span>}
      {line && <span className="org-thread-branch-line" data-testid="org-thread-branch-line">{line}</span>}
    </span>
  );
  const dotMark = <i className="org-thread-branch-dot" style={{ background: dot }} aria-hidden="true" />;
  const time = <span className="org-thread-branch-time" title={fullTime(t.updatedAt)}>{timeAgo(t.updatedAt, { now })}</span>;
  // A row of the threads he moved, a session named or a split made shows nothing of this.
  const walnut = placedByWalnut(t) && !moved ? (
    <div className="org-thread-branch-auto" data-testid="org-thread-branch-auto">
      <span>Walnut put it here</span>
      <button type="button" className="btn btn-sm btn-link btn-link-inline" data-testid="org-thread-branch-takeout" title="Walnut read it as part of this matter: take it out to its own card" onClick={() => { void move(t, null, parentTitle); }}>Take out</button>
    </div>
  ) : null;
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
      {walnut}
    </li>
  );
}
