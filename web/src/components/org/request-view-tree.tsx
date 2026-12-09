/**
 * Sub-threads on the new Threads screen (experiment threads_request_view, with threads_layers on; the
 * model is request-view-tree-model.ts):
 *
 *   Parent line   under a sub-thread's title, in the list and on its page: "Parent: <title>", the
 *                 title a link that opens the parent's page (a named parent, which has no page, opens
 *                 the tree), and "started from #57 · A1" when he branched it out from one reply.
 *   Sub-threads   on a parent's page: each branch, a link to its page, with its requests' counts; under
 *                 the request a branch started from, "Sub-thread started here".
 *   Tree          one click from the list (List / Tree): every top-level thread with its branches, each
 *                 row its counts and a link to its page.
 *
 * Branch out itself is on the request's head and on a reply card (request-view-cards.tsx).
 */
import type { BranchFrom, ParentLine } from '@open-walnut/thread-groups';
import type { OrgThread } from '@/api/org-threads';
import { EmptyState } from '@/components/common/EmptyState';
import { entriesOf } from './request-view-model';
import { pageCounts } from './request-view-watching';
import { startedFrom, threadLabel, type TreeNode } from './request-view-tree-model';

/** What a parent line or a row opens: a thread's page (at a request), or the tree. */
export interface TreeNav { open: (threadId: string, no?: number) => void; tree: () => void }

/** "Parent: <title>" (a link) and, for one branched out from a reply, where it started. */
export function RequestParentLine({ line, from, nav }: { line: ParentLine | undefined; from: BranchFrom | null; nav: TreeNav }) {
  if (!line) return null;
  // A parent that is a thread here opens its page; a named parent has none, so its name opens the tree.
  const go = line.named ? nav.tree : () => nav.open(line.id);
  return (
    <p className="org-request-note org-request-parent" data-testid="org-request-parent" data-parent-id={line.id}>
      Parent:{' '}
      <button type="button" className="btn btn-link org-request-link" data-testid="org-request-parent-link" title={line.named ? 'Show the tree' : 'Open the parent thread'} onClick={go}>{line.title}</button>
      {from && !line.named && (
        <>
          {' · started from '}
          <button type="button" className="btn btn-link org-request-no" data-testid="org-request-started-from" data-no={from.req} onClick={() => nav.open(line.id, from.req)}>#{from.req}{from.name ? ` · ${from.name}` : ''}</button>
        </>
      )}
    </p>
  );
}

/** A branch as a link to its page, with its requests' counts. */
function BranchLink({ t, nav }: { t: OrgThread; nav: TreeNav }) {
  return (
    <li className="org-request-subthread" data-testid="org-request-subthread" data-thread-id={t.id}>
      <button type="button" className="btn btn-link org-request-link" data-testid="org-request-subthread-open" onClick={() => nav.open(t.id)}>{threadLabel(t)}</button>
      <span className="org-request-note"> {'·'} {pageCounts(entriesOf(t))}</span>
    </li>
  );
}

/** A parent's page: its sub-threads, each a link with its counts. */
export function SubThreads({ branches, nav }: { branches: readonly OrgThread[]; nav: TreeNav }) {
  if (!branches.length) return null;
  return (
    <div className="org-request-subthreads" data-testid="org-request-subthreads">
      <span className="org-request-note">Sub-threads</span>
      <ul className="org-request-subthread-list">{branches.map((t) => <BranchLink key={t.id} t={t} nav={nav} />)}</ul>
    </div>
  );
}

/** Under a request of a parent's page: the sub-threads he branched out from one of its replies. */
export function StartedHere({ branches, nav }: { branches: readonly OrgThread[]; nav: TreeNav }) {
  if (!branches.length) return null;
  return (
    <p className="org-request-note" data-testid="org-request-started-here">
      Sub-thread started here:{' '}
      {branches.map((t, i) => (
        <span key={t.id}>{i ? ', ' : ''}<button type="button" className="btn btn-link org-request-link" data-testid="org-request-started-here-link" data-thread-id={t.id} onClick={() => nav.open(t.id)}>{threadLabel(t)}</button>{startedFrom(t)?.name ? ` (from ${startedFrom(t)!.name})` : ''}</span>
      ))}
    </p>
  );
}

/** The whole tree: each top-level thread and its branches, each row its counts, a click opens it. */
export function RequestTree({ tree, nav }: { tree: readonly TreeNode[]; nav: TreeNav }) {
  if (!tree.length) return <EmptyState size="section" title="No open threads" testId="org-request-tree-empty" />;
  const row = (n: TreeNode, depth: number) => (
    <li key={n.id} className={`org-request-tree-row${depth ? ' is-branch' : ''}`} data-testid="org-request-tree-row" data-thread-id={n.id} data-depth={depth}>
      {n.t
        ? <button type="button" className="btn btn-link org-request-thread-title" data-testid="org-request-tree-open" onClick={() => nav.open(n.id)}>{threadLabel(n.t)}</button>
        : <span className="org-request-tree-name" data-testid="org-request-tree-name">{n.title}</span>}
      {n.t && <span className="org-request-note" data-testid="org-request-tree-counts">{pageCounts(entriesOf(n.t))}</span>}
      {n.branches.length > 0 && <ul className="org-request-tree-branches">{n.branches.map((b) => row(b, depth + 1))}</ul>}
    </li>
  );
  return <ul className="org-request-tree" data-testid="org-request-tree">{tree.map((n) => row(n, 0))}</ul>;
}
