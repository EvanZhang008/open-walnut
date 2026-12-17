/**
 * Organize at the top of one node's Threads (experiment threads_organize): the Organize key among
 * the keys of the list's one bar row, after Clear all, and under that row the panel of the run on
 * its way or just ended. Off, nothing of it exists: the list's bar row is drawn without the key.
 *
 * The list draws its bar row: `bar` is handed the key (or nothing) and returns that row
 * (the Threads list, OrgThreads.tsx, and the new Threads screen's list, OrgRequestView.tsx; ThreadListBar.tsx), so the list has one row whatever is on: the sweep's count,
 * Clear all, this key. The key and the panel share one run, kept per node (useThreadOrganize.ts).
 */
import type { ReactNode } from 'react';
import { useExperimental } from '@/hooks/useExperimental';
import { ORGANIZE_ID } from '../../../../src/core/org/organize/types';
import type { OrgThreadsState } from './org-threads-state';
import { ThreadOrganizeKey } from './ThreadOrganizeKey';
import { ThreadOrganizeRun } from './ThreadOrganizeRun';
import { useOrganizeRun } from './useThreadOrganize';

/** The node's thread store: the live list a close is read against. */
type Store = Pick<OrgThreadsState, 'threads'>;

/** The list's bar row, given the Organize key (null: no key). */
type Bar = (key: ReactNode) => ReactNode;

function OrganizeOn({ node, state, bar }: { node: string; state: Store; bar: Bar }) {
  const handle = useOrganizeRun(node, state);
  return (
    <>
      {bar(<ThreadOrganizeKey node={node} handle={handle} />)}
      <ThreadOrganizeRun node={node} handle={handle} />
    </>
  );
}

function PanelOn({ node, state }: { node: string; state: Store }) {
  return <ThreadOrganizeRun node={node} handle={useOrganizeRun(node, state)} />;
}

/**
 * The panel of the node's run alone, for a view of the same Threads that draws no bar row (the new
 * Threads screen's thread page and Tree, OrgRequestView.tsx): a run he started on the list is still
 * in sight there, with its Stop, its Retry and its undo rows. No key: a new run starts from the list.
 */
export function ThreadOrganizePanel({ node, state }: { node: string | undefined; state: Store }) {
  const on = useExperimental(ORGANIZE_ID);
  return on && node ? <PanelOn node={node} state={state} /> : null;
}

/** `node`: the task that keeps these threads; none (a list with no node of its own) has no Organize, only the list's bar. */
export function ThreadOrganize({ node, state, bar }: { node: string | undefined; state: Store; bar: Bar }) {
  const on = useExperimental(ORGANIZE_ID);
  if (!on || !node) return <>{bar(null)}</>;
  return <OrganizeOn node={node} state={state} bar={bar} />;
}
