/**
 * A panel's view that has nothing to draw yet: the view's own bar, so the bar across the panel
 * keeps its two halves, then what the column waits for, or that the read failed with a Retry.
 * Never an empty column beside the chat. Two things are waited for:
 * - the task a Threads or Board view draws from (task-view-state.ts);
 * - the code of a view, which the panel loads when the view first opens (the fallback of the
 *   panel's Suspense). 2026-12-19, on a copy of the user's data: after a reload the Threads column
 *   stood empty between the task's arrival and its pane's code.
 */
import type { ReactNode } from 'react';
import { LoadingState, UnavailableState } from '@/components/common/EmptyState';
import type { SessionSplitView } from './sessionSplitView';
import { viewLoadingTitle } from './task-view-state';

/** Each view by the name on its key in the panel's header. */
export const VIEW_NAME: Record<SessionSplitView, string> = {
  changed: 'Changed', files: 'Files', terminal: 'Terminal', code: 'Code', inbox: 'Inbox', web: 'Web', board: 'Board', threads: 'Threads', app: 'App',
};

/** What a failed read leaves to say: the task's own record, or the conversation's (which names the task). */
const FAILED = {
  task: { title: "Couldn't load this task", hint: 'The chat beside it still works.' },
  record: { title: "Couldn't load this conversation's task", hint: 'Its record could not be read.' },
} as const;

export function TaskViewWaiting({ view, waitsFor = 'task', failed = null, onRetry, barRightSlot }: {
  view: SessionSplitView;
  /** The task the view draws from, or the view's own code. */
  waitsFor?: 'task' | 'code';
  /** Every try of that read failed: say so and offer Retry, instead of loading for good. Null: still on its way. */
  failed?: 'task' | 'record' | null;
  /** Reads again what failed. */
  onRetry?: () => void;
  /** Chat segment of the full-width bar (see SessionFileExplorer.barRightSlot). */
  barRightSlot?: ReactNode;
}) {
  return (
    <div className="session-threads-pane" data-testid="task-view-waiting" data-view={view} data-waits-for={waitsFor} data-state={failed ? 'failed' : 'waits'}>
      <div className="session-threads-bar">
        <span className="split-bar-title session-threads-bar-title">{VIEW_NAME[view]}</span>
        <div className="session-threads-bar-right">{barRightSlot}</div>
      </div>
      {failed ? (
        <UnavailableState size="pane" testId="task-view-unavailable" data={{ failed }} {...FAILED[failed]} onRetry={onRetry} />
      ) : (
        <LoadingState size="pane" testId="task-view-loading" title={viewLoadingTitle(VIEW_NAME[view], waitsFor)} />
      )}
    </div>
  );
}
