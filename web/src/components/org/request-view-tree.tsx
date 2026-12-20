/**
 * Sub-threads on the new Threads screen (experiment threads_request_view, with threads_layers on; the
 * model is request-view-tree-model.ts):
 *
 *   Parent line   under a sub-thread's title, in the list and on its page: "Parent: <title>", the
 *                 title a link that opens the parent's page (a named parent's page lists its
 *                 sub-threads), and "started from #57 · A1" when he branched it out from one reply,
 *                 a link that opens that reply (unfolded, focused) wherever its request is now.
 *   Sub-threads   on a parent's page: each branch, a link to its page, with its requests' counts; under
 *                 the request a branch started from, "Sub-thread started here".
 *   Tree          one click from the list (List / Tree): every top-level thread with its branches, each
 *                 row its counts and a link to its page; closed ones with no branch folded at its end.
 *
 * Branch out itself is on the request's head and on a reply card (request-view-cards.tsx).
 */
import { Fragment } from 'react';
import type { BranchFrom, ParentLine } from '@open-walnut/thread-groups';
import type { OrgThread } from '@/api/org-threads';
import { EmptyState } from '@/components/common/EmptyState';
import { DisclosureButton } from '@/components/controls';
import { usePageViewOf } from '@/utils/view-memory';
import { ICON_CHEVRON_LEFT } from '@/components/common/Icons';
import { entriesOf, REQUEST_VIEW_PAGE } from './request-view-model';
import { pageCounts } from './request-view-watching';
import { closedAlone, startedFrom, threadLabel, type MovedOut, type TreeNode } from './request-view-tree-model';

const isFlag = (v: unknown): v is boolean => typeof v === 'boolean';

/** What a parent line or a row opens: a thread's page (at a request, at one of its replies), a named parent's page, or the tree. */
export interface TreeNav { open: (threadId: string, no?: number, name?: string) => void; tree: () => void }

/** A count line ("1 in progress · 2 for your information"): it wraps between its counts, never inside one. */
export function Counts({ text, testId }: { text: string; testId?: string }) {
  const parts = text.split(' \u00b7 ');
  return (
    <span className="org-request-note org-request-counts" {...(testId ? { 'data-testid': testId } : {})}>
      {parts.map((p, i) => <Fragment key={i}>{i ? ' ' : ''}<span className="org-request-counts-part">{i ? '\u00b7 ' : ''}{p}</span></Fragment>)}
    </span>
  );
}

/** "Parent: <title>" (a link to the parent's page) and, for one branched out from a reply, where it started (a link to that reply). */
export function RequestParentLine({ line, from, nav }: { line: ParentLine | undefined; from: BranchFrom | null; nav: TreeNav }) {
  if (!line) return null;
  return (
    <p className="org-request-note org-request-parent" data-testid="org-request-parent" data-parent-id={line.id}>
      Parent:{' '}
      <button type="button" className="btn btn-link btn-link-inline" data-testid="org-request-parent-link" title="Open the parent thread" onClick={() => nav.open(line.id)}>{line.title}</button>
      {from && !line.named && (
        <>
          {' \u00b7 started from '}
          <button type="button" className="btn btn-link btn-link-inline" data-testid="org-request-started-from" data-no={from.req} data-name={from.name ?? ''} onClick={() => nav.open(line.id, from.req, from.name)}>#{from.req}{from.name ? ` \u00b7 ${from.name}` : ''}</button>
        </>
      )}
    </p>
  );
}

/** A branch as a link to its page, with its requests' counts. */
function BranchLink({ t, nav }: { t: OrgThread; nav: TreeNav }) {
  return (
    <li className="org-request-subthread" data-testid="org-request-subthread" data-thread-id={t.id}>
      <button type="button" className="btn btn-link btn-link-inline" data-testid="org-request-subthread-open" onClick={() => nav.open(t.id)}>{threadLabel(t)}</button>
      {' '}<Counts text={pageCounts(entriesOf(t))} />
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
        <span key={t.id}>{i ? ', ' : ''}<button type="button" className="btn btn-link btn-link-inline" data-testid="org-request-started-here-link" data-thread-id={t.id} onClick={() => nav.open(t.id)}>{threadLabel(t)}</button>{startedFrom(t)?.name ? ` (from ${startedFrom(t)!.name})` : ''}</span>
      ))}
    </p>
  );
}

/** Where a request stood before his Branch out moved it: one line, a link to the sub-thread it is in now. */
export function MovedOutLine({ m, nav }: { m: MovedOut; nav: TreeNav }) {
  return (
    <p className="org-request-note org-request-moved" data-testid="org-request-moved-out" data-no={m.no} data-thread-id={m.to.id}>
      #{m.no} branched out into{' '}
      <button type="button" className="btn btn-link btn-link-inline" data-testid="org-request-moved-out-link" onClick={() => nav.open(m.to.id, m.no)}>{threadLabel(m.to)}</button>
    </p>
  );
}

/** A named parent's page (a name a session gave sibling threads, no thread of its own): its sub-threads. */
export function NamedParentPage({ n, nav, onBack }: { n: TreeNode; nav: TreeNav; onBack: () => void }) {
  const branches = n.branches.map((b) => b.t!).filter(Boolean);
  return (
    <>
      <header className="org-request-page-head" data-thread-id={n.id}>
        <button type="button" className="btn btn-ghost btn-sm org-request-back" data-testid="org-request-back" onClick={onBack}><span className="wn-dir-mark is-lead" aria-hidden="true">{ICON_CHEVRON_LEFT}</span>All threads</button>
        <h3 className="org-request-page-title" data-testid="org-request-page-title" tabIndex={-1}>{n.title}</h3>
        <p className="org-request-note" data-testid="org-request-named-parent">A name for the threads under it: it holds no requests of its own.</p>
      </header>
      {branches.length ? <SubThreads branches={branches} nav={nav} /> : <EmptyState size="row" title="No sub-threads here now" />}
    </>
  );
}

/** A row's counts as the new screen says them: its requests by status. */
const threadCounts = (t: OrgThread): string => pageCounts(entriesOf(t));

/**
 * The whole tree: each top-level thread and its branches, each a whole row (its title and counts) that
 * opens it. A closed thread with no branch is folded under one "Closed" line at the end (as the
 * list's Done is), so the tree holds every thread of the node and says so. `noOpenLine` false: no
 * "No open threads" line when none is open (the cards' Tree draws open threads of tasks below it).
 * `countsOf`: a row's counts (the cards' Tree says them as each card does, thread-cards-tree-model.ts cardCounts).
 */
export function RequestTree({ tree, nav, node, noOpenLine = true, countsOf = threadCounts }: { tree: readonly TreeNode[]; nav: TreeNav; node: string; noOpenLine?: boolean; countsOf?: (t: OrgThread) => string }) {
  const [closedOpen, setClosedOpen] = usePageViewOf(REQUEST_VIEW_PAGE, 'tree-closed', node, false, isFlag);
  if (!tree.length) return <EmptyState size="section" title="No threads yet" testId="org-request-tree-empty" />;
  const row = (n: TreeNode, depth: number) => (
    <li key={n.id} className={`org-request-tree-row${depth ? ' is-branch' : ''}`} data-testid="org-request-tree-row" data-thread-id={n.id} data-depth={depth}>
      <button type="button" className="btn btn-block btn-ghost org-request-tree-open" data-testid="org-request-tree-open" onClick={() => nav.open(n.id)}>
        <span className={n.t ? 'org-request-tree-title' : 'org-request-tree-name'} data-testid={n.t ? undefined : 'org-request-tree-name'}>{n.t ? threadLabel(n.t) : n.title}</span>
        {n.t ? <Counts text={countsOf(n.t)} testId="org-request-tree-counts" /> : <Counts text={`${n.branches.length} sub-thread${n.branches.length === 1 ? '' : 's'}`} />}
      </button>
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
