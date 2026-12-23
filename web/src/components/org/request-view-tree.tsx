/**
 * The Tree of a node's Threads (thread-cards-tree.tsx, the cards' List / Tree; the model is
 * request-view-tree-model.ts threadTree): every top-level thread with its branches, each row its
 * counts and a link that opens it; closed ones with no branch folded at its end.
 */
import { Fragment, type ReactNode } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { EmptyState } from '@/components/common/EmptyState';
import { DisclosureButton } from '@/components/controls';
import { usePageViewOf } from '@/utils/view-memory';
import { REQUEST_VIEW_PAGE } from './request-view-model';
import { closedAlone, threadLabel, type TreeNode } from './request-view-tree-model';
import { GROUP_DOT } from './thread-badge';

const isFlag = (v: unknown): v is boolean => typeof v === 'boolean';

/**
 * What a row opens: the thread (or a named parent) by its id; `from`, the row's own key that was pressed.
 * `cameFrom`: the row he picked last, marked as the list's selected row when he is back in the Tree.
 */
export interface TreeNav { open: (threadId: string, from?: Element | null) => void; cameFrom?: string | null }

/**
 * The line a row's key stands on. The row he came from (its key is `aria-current`) is filled as the
 * list's selected row here (org-requests.css), under the key and not on it: the key stays the button family's own.
 */
export function RowLine({ children }: { children: ReactNode }) {
  return <span className="org-request-tree-line">{children}</span>;
}

/**
 * A row's signal, before its name: the red dot a card's head draws for Needs you (ThreadState.tsx,
 * .org-thread-state i; thread-badge.ts GROUP_DOT), on a row with something that needs him. Every row
 * keeps its place, so the names stand in one column with or without it. The row's counts say it in
 * words: the dot is a picture only.
 */
export function Signal({ on }: { on: boolean }) {
  return (
    <span className="org-thread-state org-request-tree-signal" aria-hidden="true" {...(on ? { 'data-testid': 'org-request-tree-signal' } : {})}>
      {on && <i style={{ background: GROUP_DOT.needs }} />}
    </span>
  );
}

/** A count line ("1 in progress · 2 for your information"): it wraps between its counts, never inside one. */
export function Counts({ text, testId }: { text: string; testId?: string }) {
  const parts = text.split(' \u00b7 ');
  return (
    <span className="org-request-note org-request-counts" {...(testId ? { 'data-testid': testId } : {})}>
      {parts.map((p, i) => <Fragment key={i}>{i ? ' ' : ''}<span className="org-request-counts-part">{i ? '\u00b7 ' : ''}{p}</span></Fragment>)}
    </span>
  );
}

/**
 * The whole tree: each top-level thread and its branches, each a whole row (its title and counts) that
 * opens it. A closed thread with no branch is folded under one "Closed" line at the end (as the
 * list's Done is), so the tree holds every thread of the node and says so. `noOpenLine` false: no
 * "No open threads" line when none is open (the cards' Tree draws open threads of tasks below it).
 * `countsOf`: a row's counts (the cards' Tree says them as each card does, thread-cards-tree-model.ts cardCounts).
 * `needsOf`: whether a row has something that needs him (its Signal).
 */
export function RequestTree({ tree, nav, node, noOpenLine = true, countsOf, needsOf }: { tree: readonly TreeNode[]; nav: TreeNav; node: string; noOpenLine?: boolean; countsOf: (t: OrgThread) => string; needsOf: (t: OrgThread) => boolean }) {
  const [closedOpen, setClosedOpen] = usePageViewOf(REQUEST_VIEW_PAGE, 'tree-closed', node, false, isFlag);
  if (!tree.length) return <EmptyState size="section" title="No threads yet" testId="org-request-tree-empty" />;
  const row = (n: TreeNode, depth: number) => (
    <li key={n.id} className={`org-request-tree-row${depth ? ' is-branch' : ''}`} data-testid="org-request-tree-row" data-thread-id={n.id} data-depth={depth}>
      <RowLine>
        <button type="button" className="btn btn-block btn-ghost org-request-tree-open" data-testid="org-request-tree-open" aria-current={nav.cameFrom === n.id ? 'true' : undefined} onClick={(e) => nav.open(n.id, e.currentTarget)}>
          <Signal on={!!n.t && needsOf(n.t)} />
          <span className={n.t ? 'org-request-tree-title' : 'org-request-tree-name'} data-testid={n.t ? undefined : 'org-request-tree-name'}>{n.t ? threadLabel(n.t) : n.title}</span>
          {n.t ? <Counts text={countsOf(n.t)} testId="org-request-tree-counts" /> : <Counts text={`${n.branches.length} sub-thread${n.branches.length === 1 ? '' : 's'}`} />}
        </button>
      </RowLine>
      {n.branches.length > 0 && <ul className="org-request-tree-branches">{n.branches.map((b) => row(b, depth + 1))}</ul>}
    </li>
  );
  const shown = tree.filter((n) => !closedAlone(n));
  const closed = tree.filter(closedAlone);
  return (
    <>
      {shown.length > 0 ? <ul className="org-request-tree" data-testid="org-request-tree">{shown.map((n) => row(n, 0))}</ul> : noOpenLine && <EmptyState size="row" title="No open threads" testId="org-request-tree-empty" />}
      {closed.length > 0 && (
        <div className="org-request-tree-closed" data-testid="org-request-tree-closed">
          <DisclosureButton expanded={closedOpen} data-testid="org-request-tree-closed-toggle" trailing={<span className="org-request-count">{closed.length} {closed.length === 1 ? 'thread' : 'threads'}</span>} onClick={() => setClosedOpen((v) => !v)}>Closed</DisclosureButton>
          {closedOpen && <ul className="org-request-tree">{closed.map((n) => row(n, 0))}</ul>}
        </div>
      )}
    </>
  );
}
