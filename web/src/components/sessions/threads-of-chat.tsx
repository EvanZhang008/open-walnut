/**
 * What a session panel shows of its task's Threads, each drawn by its own small component: a read of
 * the threads (a send opens one, files its delivery, and the node titles it: three reads for one
 * message) draws these and what they hold, never the panel's body (over a thousand hooks) or its
 * chat. 2026-12-02: on the Org page a send drew the panel body and the chat history 13 to 14 times,
 * 3 of them for the node's threads moving.
 */
import { useContext, type ReactNode } from 'react';
import { useOrgThreads, useOrgThreadsShown } from '@/components/org/useOrgThreads';
import { ReplyThreadsContext } from './reply-thread-line';

/**
 * Reads the task's threads (while `taskId` is given) and hands them to the thread lines under the
 * chat's messages (ReplyThreadsContext), which print a thread's title. Without a task it hands on
 * the list of the host above (the Org page's node). Its children are the panel's, made by the panel:
 * they draw when the panel does, not when the threads change.
 */
export function ThreadsOfChat({ taskId, children }: { taskId: string | undefined; children: ReactNode }) {
  const outer = useContext(ReplyThreadsContext);
  const { threads } = useOrgThreads(taskId, !!taskId);
  return <ReplyThreadsContext.Provider value={taskId ? threads : outer}>{children}</ReplyThreadsContext.Provider>;
}

/** The count on the chat's Threads chip: how many threads show for him (nothing at none). */
export function ThreadsChipCount({ taskId }: { taskId: string }) {
  const shown = useOrgThreadsShown(taskId);
  if (shown === 0) return null;
  return <span className="badge badge-count badge-accent session-action-chip-count" data-testid="session-threads-chip-count">{shown}</span>;
}
