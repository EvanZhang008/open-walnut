/**
 * A parent thread drawn as one card, its branches its rows (experiment threads_layers, variant A the
 * user chose 2026-12-02; the rule of what is a row and where the card sits is
 * core/org/thread-layers-view.ts). Rule 10:
 *  - folded (the default): the rows with something new for him (waiting on him, with a result), then
 *    one last row "N more in progress" that unfolds the card;
 *  - unfolded (a click on its head, kept per parent with usePageViewOf): every row, at most 10, then
 *    "Show 10 more";
 *  - a click on a row opens that branch in place as its own full card (its × folds it back to the
 *    row); its Acknowledge takes it out of the card, as on any card (useLeaveCard).
 * Acknowledge all acknowledges only the rows with a result (rule 8), through the one leave path.
 */
import { useState, type ReactNode } from 'react';
import type { ParentEntry } from '@open-walnut/thread-groups';
import type { OrgThread } from '@/api/org-threads';
import { isBoolean, usePageViewOf } from '@/utils/view-memory';
import { fullTime, timeAgo } from '@/utils/time';
import { log } from '@/utils/log';
import { DisclosureButton } from '@/components/controls';
import { useLeaveMany } from './useLeaveCard';
import { useThreadLayers } from './thread-layers-context';
import { ThreadBranchRow } from './ThreadBranchRow';
import '@/styles/thread-layers.css';

/** Rows shown per step once the card is unfolded. */
export const ROWS_STEP = 10;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The dark mark on the head: what is new for him. Pure. */
export function parentMark(c: ParentEntry<unknown>['counts']): string {
  const parts: string[] = [];
  if (c.needs) parts.push(`${c.needs} waiting on you`);
  if (c.results) parts.push(plural(c.results, 'new result', 'new results'));
  return parts.join(', ');
}

/** The grey line under the head: every branch it holds, by where it stands. Pure. */
export function parentRollUp(c: ParentEntry<unknown>['counts']): string {
  const parts = [
    c.needs ? `${c.needs} waiting on you` : '',
    c.results ? `${c.results} with ${c.results === 1 ? 'a result' : 'results'}` : '',
    c.progress ? `${c.progress} in progress` : '',
    c.moved ? `${c.moved} in other lists` : '',
  ].filter(Boolean);
  return `${plural(c.rows, 'branch', 'branches')}: ${parts.join(', ')}`;
}

export function ThreadParentCard({ entry }: { entry: ParentEntry<OrgThread> }) {
  const layers = useThreadLayers();
  const [unfolded, setUnfolded] = usePageViewOf('org', 'threads.parentOpen', entry.parent.id, false, isBoolean);
  const [step, setStep] = useState(ROWS_STEP);
  // The branch he opened in place (one at a time): its own card stands where its row stood.
  const [inPlaceId, setInPlaceId] = useState<string | null>(null);
  const leave = useLeaveMany(layers?.state);
  if (!layers) return null;
  const fresh = entry.rows.filter((r) => r.kind === 'needs' || r.kind === 'result');
  const rows = unfolded ? entry.rows.slice(0, step) : fresh;
  const hiddenN = entry.rows.length - rows.length;
  const toggle = () => { setUnfolded(!unfolded); setStep(ROWS_STEP); };
  const ackable = entry.ackable;
  const ackAll = () => {
    log.info('org-threads', 'acknowledge all of a parent', { parentId: entry.parent.id, threadIds: ackable.map((t) => t.id) });
    void leave.patch(ackable.map((t) => t.id), { close: 'acked' });
  };
  const mark = parentMark(entry.counts);
  const items: ReactNode[] = rows.map((row) => (row.thread.id === inPlaceId && row.kind !== 'moved' && row.kind !== 'needs'
    ? <li key={row.thread.id} className="org-thread-branch-open" data-testid="org-thread-branch-card">
        <ul className="org-thread-list">{layers.card(row.thread, { onClose: () => setInPlaceId(null) })}</ul>
      </li>
    : <ThreadBranchRow key={row.thread.id} row={row} now={layers.now} node={layers.node} onOpen={setInPlaceId} />));
  return (
    <li className="org-thread-parent" data-testid="org-thread-parent" data-parent-key={entry.key} data-parent-id={entry.parent.id} data-open={unfolded ? 'true' : 'false'}>
      <DisclosureButton
        block expanded={unfolded} className="org-thread-parent-head" data-testid="org-thread-parent-head" onClick={toggle}
        trailing={<span className="org-thread-branch-time" title={fullTime(entry.newest)}>{entry.newest ? timeAgo(entry.newest, { now: layers.now }) : ''}</span>}
      >
        <span className="org-thread-parent-title" data-testid="org-thread-parent-title">
          {entry.parent.title}
          {mark && <span className="badge badge-accent org-thread-parent-mark" data-testid="org-thread-parent-mark">{mark}</span>}
        </span>
        <span className="org-thread-parent-roll" data-testid="org-thread-parent-roll">{parentRollUp(entry.counts)}</span>
      </DisclosureButton>
      {items.length > 0 && <ul className="org-thread-branches" data-testid="org-thread-branches">{items}</ul>}
      {!unfolded && hiddenN > 0 && (
        <DisclosureButton expanded={false} className="org-thread-parent-more" data-testid="org-thread-parent-rest" onClick={toggle}>
          {`${hiddenN} more ${hiddenN === entry.counts.progress ? 'in progress' : 'in progress or in other lists'}`}
        </DisclosureButton>
      )}
      {unfolded && hiddenN > 0 && (
        <DisclosureButton expanded={false} className="org-thread-parent-more" data-testid="org-thread-parent-more" onClick={() => setStep(step + ROWS_STEP)} trailing={<span className="org-thread-parent-left">{`${hiddenN} more`}</span>}>
          {`Show ${Math.min(ROWS_STEP, hiddenN)} more`}
        </DisclosureButton>
      )}
      {ackable.length > 0 && (
        <div className="org-thread-parent-foot">
          <button type="button" className="btn btn-sm" data-testid="org-thread-parent-ack-all" onClick={ackAll}>{`Acknowledge all · ${ackable.length}`}</button>
          <span className="org-thread-parent-hint">Only the ones with a result</span>
        </div>
      )}
    </li>
  );
}
