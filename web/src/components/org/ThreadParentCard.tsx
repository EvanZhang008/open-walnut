/**
 * A parent thread drawn as one card, its branches its rows (experiment threads_layers, variant A the
 * user chose 2026-12-02; the rule of what is a row and where the card sits is
 * core/org/thread-layers-view.ts). Rule 10:
 *  - folded (the default): the rows with something new for him (waiting on him, with a result, a
 *    branch that just arrived, marked New), then one last row "N more in progress" that unfolds it;
 *  - unfolded (a click on its head, kept per parent with usePageViewOf): every row, at most 10, then
 *    "Show 10 more"; unfolding it marks its arrivals seen;
 *  - a click on a row opens that branch in place as its own full card (its × folds it back to the
 *    row), brought into view inside the pane; its Acknowledge takes it out of the card.
 * The parent's own thread is no row: the head reaches it (opened in place, or its own card).
 * Acknowledge all acknowledges only the rows with a result (rule 8), through the one leave path.
 */
import { useId, useRef, useState, type ReactNode } from 'react';
import type { LayerRow, ParentEntry } from '@open-walnut/thread-groups';
import type { OrgThread } from '@/api/org-threads';
import { isBoolean, usePageViewOf } from '@/utils/view-memory';
import { fullTime, timeAgo } from '@/utils/time';
import { log } from '@/utils/log';
import { scrollBoxOf } from '@/utils/open-at-newest';
import { DisclosureButton } from '@/components/controls';
import { useLeaveMany } from './useLeaveCard';
import { useThreadLayers } from './thread-layers-context';
import { askThreadFocus } from './thread-focus';
import { ThreadBranchRow, latestLine } from './ThreadBranchRow';
import { GROUP_DOT } from './thread-badge';
import '@/styles/thread-layers.css';

/** Rows shown per step once the card is unfolded. */
export const ROWS_STEP = 10;
/** A branch put under the parent this recently, and after he last unfolded the card, is new to him. */
export const ARRIVED_MS = 24 * 60 * 60_000;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const isIso = (v: unknown): v is string => typeof v === 'string';

/** Whether a row's branch arrived since he last unfolded the card (`seen`), within ARRIVED_MS. Pure. */
export function arrived(row: LayerRow<OrgThread>, seen: string, now: number): boolean {
  const at = row.thread.branchOf?.at;
  if (!at || row.kind === 'moved') return false;
  return at > seen && now - Date.parse(at) < ARRIVED_MS;
}

/** One part of the card's one summary line; `needs` is drawn as Needs you is (red), `fresh` stands out. */
export interface RollPart { words: string; kind?: 'needs' | 'fresh' }

/**
 * The card's one summary line (2026-12-02 review: a badge and a sentence said the counts twice):
 * every branch it holds by where it stands, and the new ones. Pure.
 */
export function parentRollUp(c: ParentEntry<unknown>['counts'], arrivals = 0): RollPart[] {
  const parts: RollPart[] = [
    ...(c.needs ? [{ words: `${c.needs} waiting on you`, kind: 'needs' as const }] : []),
    ...(c.results ? [{ words: `${c.results} with ${c.results === 1 ? 'a result' : 'results'}`, kind: 'fresh' as const }] : []),
    ...(c.progress ? [{ words: `${c.progress} in progress` }] : []),
    ...(c.moved ? [{ words: `${c.moved} in other lists` }] : []),
    ...(arrivals ? [{ words: `${arrivals} new`, kind: 'fresh' as const }] : []),
  ];
  return [{ words: `${plural(c.rows, 'branch', 'branches')}:` }, ...parts];
}


/** "Show 10 more", or the last few by their number. Pure. */
export const moreWords = (left: number) => (left > ROWS_STEP ? `Show ${ROWS_STEP} more` : `Show the last ${left}`);

/** Bring a branch opened in place into view inside its pane: its title stays, its actions as far as they fit; nothing moves when it is in view already. */
function bringIntoPane(el: HTMLElement | null): void {
  const box = scrollBoxOf(el);
  if (!el || !box) return;
  const r = el.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  if (r.bottom <= b.bottom && r.top >= b.top) return;
  box.scrollBy({ top: Math.min(r.bottom - b.bottom, r.top - b.top - 8), behavior: 'auto' });
}

export function ThreadParentCard({ entry }: { entry: ParentEntry<OrgThread> }) {
  const layers = useThreadLayers();
  const [unfolded, setUnfolded] = usePageViewOf('org', 'threads.parentOpen', entry.parent.id, false, isBoolean);
  const [seen, setSeen] = usePageViewOf('org', 'threads.parentSeen', entry.parent.id, '', isIso);
  const [step, setStep] = useState(ROWS_STEP);
  // The thread he opened in place (one at a time, a branch or the parent's own): its card stands where its row stood.
  const [inPlaceId, setInPlaceId] = useState<string | null>(null);
  const cardId = useId();
  const leave = useLeaveMany(layers?.state, cardId);
  const rootRef = useRef<HTMLLIElement>(null);
  if (!layers) return null;
  const now = layers.now;
  const isNew = (row: LayerRow<OrgThread>) => arrived(row, seen, now);
  const fresh = entry.rows.filter((r) => r.kind === 'needs' || r.kind === 'result' || isNew(r));
  const arrivals = entry.rows.filter((r) => r.kind === 'progress' && isNew(r)).length;
  const rows = unfolded ? entry.rows.slice(0, step) : fresh;
  const hiddenN = entry.rows.length - rows.length;
  const toggle = () => {
    setUnfolded(!unfolded);
    setStep(ROWS_STEP);
    // Unfolded, every branch is in sight: none is new any more.
    if (!unfolded) setSeen(new Date(now).toISOString());
  };
  const open = (id: string | null) => {
    setInPlaceId(id);
    // Two frames on: the list's own hold (useThreadsHold) has put the page right for the card that came in by then, so this measures the settled place (in WebKit the hold's correction came after a one-frame wait and the two added up: the title ended above the pane).
    if (id) requestAnimationFrame(() => requestAnimationFrame(() => bringIntoPane(rootRef.current?.querySelector<HTMLElement>(`[data-testid="org-thread-branch-card"][data-thread-id="${CSS.escape(id)}"]`) ?? null)));
  };
  const ackable = entry.ackable;
  const ackAll = () => {
    log.info('org-threads', 'acknowledge all of a parent', { parentId: entry.parent.id, threadIds: ackable.map((t) => t.id) });
    void leave.patch(ackable.map((t) => t.id), { close: 'acked' });
  };
  const inPlace = (t: OrgThread) => (
    <li key={t.id} className="org-thread-branch-open" data-testid="org-thread-branch-card" data-thread-id={t.id}>
      <ul className="org-thread-list">{layers.card(t, { onClose: () => setInPlaceId(null) })}</ul>
    </li>
  );
  const items: ReactNode[] = rows.map((row) => (row.thread.id === inPlaceId && row.kind !== 'moved' && row.kind !== 'needs'
    ? inPlace(row.thread)
    : <ThreadBranchRow key={row.thread.id} row={row} now={now} node={layers.node} state={layers.state} cardId={cardId} parentTitle={entry.parent.title} isNew={isNew(row)} onOpen={open} />));
  const self = entry.self;
  const roll = parentRollUp(entry.counts, arrivals);
  return (
    <li ref={rootRef} className="org-thread org-thread-parent" data-testid="org-thread-parent" data-parent-key={entry.key} data-parent-id={entry.parent.id} data-branches={entry.rows.map((r) => r.thread.id).join(' ')} data-open={unfolded ? 'true' : 'false'}>
      <DisclosureButton
        block expanded={unfolded} className="org-thread-parent-head" data-testid="org-thread-parent-head" onClick={toggle}
        trailing={<span className="org-thread-branch-time" title={fullTime(entry.newest)}>{entry.newest ? timeAgo(entry.newest, { now }) : ''}</span>}
      >
        <span className="org-thread-parent-title" data-testid="org-thread-parent-title">{entry.parent.title}</span>
        <span className="org-thread-parent-roll" data-testid="org-thread-parent-roll">
          {roll.map((p, i) => (
            <span key={p.words} className={p.kind ? `org-thread-parent-part is-${p.kind}` : 'org-thread-parent-part'} data-testid={p.kind === 'needs' ? 'org-thread-parent-needs' : undefined}>
              {p.kind === 'needs' && <i className="org-thread-parent-dot" style={{ background: GROUP_DOT.needs }} aria-hidden="true" />}
              {p.words}{i > 0 && i < roll.length - 1 ? ',' : ''}{i < roll.length - 1 ? ' ' : ''}
            </span>
          ))}
        </span>
      </DisclosureButton>
      {self && (
        // The parent's own thread: its latest line, and the way to its card (in place, or where it is drawn).
        <p className="org-thread-parent-self" data-testid="org-thread-parent-self">
          <span className="org-thread-branch-line">{latestLine(self.thread)}</span>{' · '}
          <button
            type="button" className="btn btn-sm btn-link btn-link-inline" data-testid="org-thread-parent-self-open"
            title={self.inCard ? 'Open this thread here as its own card' : 'Show this thread\'s own card'}
            onClick={() => (self.inCard ? open(inPlaceId === self.thread.id ? null : self.thread.id) : layers.node && askThreadFocus(layers.node, self.thread.id))}
          >{self.inCard && inPlaceId === self.thread.id ? 'Close the thread' : 'Open the thread'}</button>
        </p>
      )}
      {self?.inCard && inPlaceId === self.thread.id && <ul className="org-thread-branches is-self">{inPlace(self.thread)}</ul>}
      {items.length > 0 && <ul className="org-thread-branches" data-testid="org-thread-branches">{items}</ul>}
      {!unfolded && hiddenN > 0 && (
        <DisclosureButton expanded={false} className="org-thread-parent-more" data-testid="org-thread-parent-rest" onClick={toggle}>
          {`${hiddenN} more ${hiddenN === entry.counts.progress - (arrivals) ? 'in progress' : 'in progress or in other lists'}`}
        </DisclosureButton>
      )}
      {unfolded && hiddenN > 0 && (
        <DisclosureButton expanded={false} className="org-thread-parent-more" data-testid="org-thread-parent-more" onClick={() => setStep(step + ROWS_STEP)}>
          {moreWords(hiddenN)}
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
