/**
 * What a session panel shows of its task's Threads, each drawn by its own small component: a read of
 * the threads (a send opens one, files its delivery, and the node titles it: three reads for one
 * message) draws these and what they hold, never the panel's body (over a thousand hooks) or its
 * chat. 2026-12-02: on the Org page a send drew the panel body and the chat history 13 to 14 times,
 * 3 of them for the node's threads moving.
 */
import { useContext, type ReactNode } from 'react';
import { useOrgThreads, useOrgThreadsShown, useThreadsSource } from '@/components/org/useOrgThreads';
import { ReplyThreadsContext } from './reply-thread-line';

/**
 * Reads the task's threads (while `taskId` is given) and hands where they are kept to the leaves of
 * the chat's messages that print something of them (ReplyThreadsContext, read through useThreadsOf).
 * Without a task it hands on the one of the host above (the Org page's node). What it hands on is
 * the same object while the task is the same, so a write of a thread draws the leaf whose answer
 * changed and no other message; its children are the panel's, made by the panel: they draw when the
 * panel does.
 */
export function ThreadsOfChat({ taskId, children }: { taskId: string | undefined; children: ReactNode }) {
  const outer = useContext(ReplyThreadsContext);
  // Mounted for as long as the chat shows: it starts the reads and hears the node's events.
  useOrgThreads(taskId, !!taskId);
  const own = useThreadsSource(taskId, !!taskId);
  return <ReplyThreadsContext.Provider value={taskId ? own : outer}>{children}</ReplyThreadsContext.Provider>;
}

/** The count on the chat's Threads chip: how many threads show for him (nothing at none). */
export function ThreadsChipCount({ taskId }: { taskId: string }) {
  const shown = useOrgThreadsShown(taskId);
  if (shown === 0) return null;
  return <span className="badge badge-count badge-accent session-action-chip-count" data-testid="session-threads-chip-count">{shown}</span>;
}
