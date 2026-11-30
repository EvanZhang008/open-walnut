/**
 * A task's Needs you that is its own thread's (user-status.ts askThreadOf: source thread), drawn as
 * that thread's card wherever the task's asks are listed (2026-11-30, the user, on a node's Needs
 * you list where such a row read 'Answer the thread "<title>"' with a box and nothing else: are
 * those threads at all, and the description is incomplete). An ask and its thread are one object,
 * drawn once: the same card the task's own Threads view draws (OrgThreads ThreadItem: its title,
 * summary, choices as buttons, the box that files a reply in the thread, its × and Snooze), with
 * the task named above it as the list names every other row's, and how many more of its threads
 * wait on him. The thread is read through the task's shared Threads store (useOrgThreads), so an
 * answer here and in its Threads view is one write, and the card goes the moment his reply makes
 * the thread the task's move again; the row follows when the task's status does.
 *
 * Until the thread is read (or when it cannot be) the card says what the thread asks in its own
 * words, the status's line: never a blank row. A surface with room for only one line says that
 * line (the status's ask, needsLineOf; guard: tests/web/thread-ask-surfaces-guard.test.ts).
 */
import { useMemo, type ReactNode } from 'react';
import type { Task } from '@open-walnut/core';
import { askThreadOf, type AskThread } from '@open-walnut/user-status';
import { sharedAnswers, snoozedNow } from '@open-walnut/thread-view';
import { orgDisplayTitle } from '@open-walnut/org-tree';
import type { ImageAttachment } from '@/api/chat';
import type { OrgThread } from '@/api/org-threads';
import { AgentText } from '@/components/common/AgentText';
import { useSessionSend } from '@/hooks/useSessionSend';
import { taskTextSource } from '@/utils/agent-text-source';
import { useMinuteNow } from '@/utils/minute-clock';
import { resolveTaskSessionId } from '@/utils/session-status';
import { ThreadItem } from './OrgThreads';
import { useNamedTasks } from './useNamedTasks';
import { useOrgThreads } from './useOrgThreads';
import { useOpenThread } from './open-thread';

/** The thread the card shows: the one the status names, else the first of the task's that waits on him. */
function threadShown(list: readonly OrgThread[] | null, ref: AskThread): OrgThread | undefined {
  if (!list) return undefined;
  return list.find((t) => t.id === ref.id) ?? list.find((t) => !t.closed && !t.owner && t.state === 'needs');
}

export function ThreadAskCard({ task, head }: {
  task: Task;
  /** The task, named as the list names its other rows (a link that opens it); none under its own row. */
  head?: ReactNode;
}) {
  const ref = askThreadOf(task.user_status);
  const threads = useOrgThreads(ref ? task.id : undefined, !!ref);
  const now = useMinuteNow(!!ref);
  const sessionId = ref ? resolveTaskSessionId(task) : null;
  const { send } = useSessionSend(sessionId);
  const openThread = useOpenThread();
  const all = threads.threads;
  const t = ref ? threadShown(all, ref) : undefined;
  const shared = useMemo(() => sharedAnswers(all ?? []), [all]);
  const tasks = useNamedTasks(t?.tasks);
  if (!ref) return null;
  // His reply made it the task's move (or it closed): nothing here waits on him any more.
  if (all && t && (t.closed || t.state !== 'needs')) return null;
  const data = { 'data-task-id': task.id, 'data-thread-id': t?.id ?? ref.id } as const;
  // Not read yet (or unreadable): one line, the thread's words, under the task's name; no card to close yet.
  if (!t) {
    return (
      <div className="thread-ask-card is-line" data-testid="thread-ask-card" {...data} data-loading={all ? undefined : 'true'}>
        {head ? <div className="ask-card-title thread-ask-card-head">{head}</div> : null}
        <AgentText compact inline {...taskTextSource(task, 'needs')} text={ref.ask} shortLinks testId="thread-ask-line" />
      </div>
    );
  }
  const followUp = sessionId ? (threadId: string, text: string, images?: ImageAttachment[]) => send(sessionId, text, images, { threadId }) : null;
  return (
    <div className="thread-ask-card" data-testid="thread-ask-card" {...data}>
      {head ? <div className="ask-card-title thread-ask-card-head">{head}</div> : null}
      <ul className="org-thread-list">
        <ThreadItem t={t} all={all ?? []} shared={shared} tasks={tasks} state={threads} onFollowUp={followUp}
          name={orgDisplayTitle(task)} now={now} snoozed={snoozedNow(t, now)} owner={task} />
      </ul>
      {ref.more > 0 && (
        <button type="button" className="btn btn-link btn-sm thread-ask-card-more" data-testid="thread-ask-card-more"
          onClick={() => openThread(task.id, t.id)}>
          {ref.more} more {ref.more === 1 ? 'thread waits' : 'threads wait'} on you here
        </button>
      )}
    </div>
  );
}
