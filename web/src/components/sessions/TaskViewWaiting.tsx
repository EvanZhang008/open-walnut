/**
 * The Threads or Board view of a panel whose task is not in hand yet (task-view-state.ts): the
 * view's own bar, so the bar across the panel keeps its two halves, then what the column waits
 * for, or that the read failed with a Retry. Never an empty column beside the chat.
 */
import type { ReactNode } from 'react';
import { LoadingState, UnavailableState } from '@/components/common/EmptyState';

const NAME = { threads: 'Threads', board: 'Board' } as const;

/** What a failed read leaves to say: the task's own record, or the conversation's (which names the task). */
const FAILED = {
  task: { title: "Couldn't load this task", hint: 'The chat beside it still works.' },
  record: { title: "Couldn't load this conversation's task", hint: 'Its record could not be read.' },
} as const;

export function TaskViewWaiting({ view, failed, onRetry, barRightSlot }: {
  view: 'threads' | 'board';
  /** Every try of that read failed: say so and offer Retry, instead of loading for good. Null: still on its way. */
  failed: 'task' | 'record' | null;
  /** Reads again what failed. */
  onRetry: () => void;
  /** Chat segment of the full-width bar (see SessionFileExplorer.barRightSlot). */
  barRightSlot?: ReactNode;
}) {
  return (
    <div className="session-threads-pane" data-testid="task-view-waiting" data-view={view} data-state={failed ? 'failed' : 'waits'}>
      <div className="session-threads-bar">
        <span className="session-threads-bar-title">{NAME[view]}</span>
        <div className="session-threads-bar-right">{barRightSlot}</div>
      </div>
      {failed ? (
        <UnavailableState size="pane" testId="task-view-unavailable" data={{ 'data-failed': failed }} {...FAILED[failed]} onRetry={onRetry} />
      ) : (
        <LoadingState size="pane" testId="task-view-loading" title="Loading this task…" />
      )}
    </div>
  );
}
