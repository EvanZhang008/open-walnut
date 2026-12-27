/**
 * A task's Needs you that is its own thread's (user-status.ts askThreadOf: source thread), drawn as
 * that thread's card wherever the task's asks are listed (2026-11-30, the user, on a node's Needs
 * you list where such a row read 'Answer the thread "<title>"' with a box and nothing else: are
 * those threads at all, and the description is incomplete). An ask and its thread are one object,
 * drawn once: the same card the task's own Threads view draws (OrgThreads ThreadItem: its title,
 * summary, choices as buttons, the box that files a reply in the thread, Snooze), with the task
 * named above it as the list names every other row's, and how many more of its threads wait on
 * him, which opens the task's Threads list. The thread is read through the task's shared Threads
 * store (useOrgThreads), so an answer here and in its Threads view is one write.
 *
 *   which      the first of the task's own threads still waiting on him: the one the status names
 *              while it waits, else another that does (the named one merged, closed or answered
 *              in Threads meanwhile); none, or not read yet: one line of the status's words
 *   an answer  counts as given on the click: `onAnswer` (the Org page's answers.start, else the
 *              store's own prediction) makes the task read Working on every surface at once (the
 *              row, its section's count, a node's badge), undone when the send fails. Hiding is
 *              that prediction's, never this card's: it never draws a blank row.
 *   its ×      folds the row to one line, as every other row of the list folds (AskFold, kept
 *              per task until it asks something new); the thread's own × is off here, so the one
 *              control means one thing in the list.
 *
 * A surface with room for only one line says the status's ask (needsLineOf; guard:
 * tests/web/thread-ask-surfaces-guard.test.ts).
 *
 * Experiment ask_threads: a task's own ask a thread holds (heldAskThreadOf: the item names its
 * thread) is that thread's card too, drawn by the same ThreadItem, whose held AskCard answers
 * through the item itself (its buttons, box and Snooze). It draws only once that thread is read and
 * still holds the item (heldThreadOf); until then the row draws the item's own card
 * (useHeldAskThread says which), never nothing and never both.
 */
import { useMemo, useRef, type ReactNode } from 'react';
import type { Task } from '@open-walnut/core';
import { askThreadOf, heldAskThreadOf, type HeldAskThread } from '@open-walnut/user-status';
import { sharedAnswers, snoozedNow } from '@open-walnut/thread-view';
import { orgDisplayTitle } from '@open-walnut/org-tree';
import type { ImageAttachment } from '@/api/chat';
import type { PressRef } from '../../../../src/core/org/box-ref';
import { threadFollowUp, type ThreadBox } from './thread-follow-up-send';
import type { AckSeen } from './thread-left';
import { AskFoldLine, FOLD_WORDS, useAskFold } from '@/components/actions/AskFold';
import { markAskAnswered } from '@/components/actions/ask-pages';
import { AgentText } from '@/components/common/AgentText';
import { NoticeClose } from '@/components/common/NoticeClose';
import { useTaskStoreActions } from '@/contexts/TasksContext';
import { useSessionSend } from '@/hooks/useSessionSend';
import { taskTextSource } from '@/utils/agent-text-source';
import { useMinuteNow } from '@/utils/minute-clock';
import { resolveTaskSessionId } from '@/utils/session-status';
import type { AnswerSettle } from './OrgInlineAnswer';
import { ThreadItem } from './OrgThreads';
import { answeredHoldOf, predictAnswered } from './org-answered';
import { useNamedTasks } from './useNamedTasks';
import { useLeaveMotion } from './useLeaveMotion';
import { useOrgThreads } from './useOrgThreads';
import { useOpenThread } from './open-thread';
import { heldThreadOf, threadShown, waitingThreads } from './thread-ask-model';
import { STAY_LIVE } from '@/utils/stay-live';
import { COVER_LIST_PROPS } from './leave-motion-names';

/** The fold line's and the ×'s words, as the list's other rows say them. */
const FOLD_LABEL = 'Fold it to one line: it still waits on you';

/**
 * The thread holding the task's ask item, once it is read and still holds it (heldThreadOf); null
 * otherwise, and the row draws the item's own card. Every surface that draws the item asks this
 * first (tests/web/thread-ask-surfaces-guard.test.ts).
 */
export function useHeldAskThread(task: Task | null | undefined): HeldAskThread | null {
  const ref = heldAskThreadOf(task?.user_status);
  const threads = useOrgThreads(ref ? task!.id : undefined, !!ref);
  const now = useMinuteNow(!!ref);
  return ref && heldThreadOf(threads.threads, ref, now) ? ref : null;
}

export function ThreadAskCard({ task, head, onAnswer, foldPlace = 'task-thread-ask', tools, onClose }: {
  task: Task;
  /** The task, named as the list names its other rows (a link that opens it); none under its own row. */
  head?: ReactNode;
  /** The list's own "answered" (the Org page's answers.start); else the store's prediction alone. */
  onAnswer?: (taskId: string) => AnswerSettle;
  /** Where its fold is kept: the list's own place, so the row folds as its neighbours do. */
  foldPlace?: string;
  /** The list's own tools on a held ask's card, left of its Snooze (the lead's Tasks page: Quote). */
  tools?: ReactNode;
  /** Its × where the room around it folds instead (the strip above a chat); else the list's fold. */
  onClose?: () => void;
}) {
  const own = askThreadOf(task.user_status);
  const held = own ? null : heldAskThreadOf(task.user_status);
  const ref = own ?? held;
  const threads = useOrgThreads(ref ? task.id : undefined, !!ref);
  const now = useMinuteNow(!!ref);
  const sessionId = ref ? resolveTaskSessionId(task) : null;
  const { send } = useSessionSend(sessionId);
  const store = useTaskStoreActions();
  const openThread = useOpenThread();
  const all = threads.threads;
  const t = held ? heldThreadOf(all, held, now) : ref ? threadShown(all, ref, now) : undefined;
  const shared = useMemo(() => sharedAnswers(all ?? []), [all]);
  const tasks = useNamedTasks(t?.tasks);
  const fold = useAskFold(foldPlace, ref ? task.id : '', ref ? `${ref.id}|${ref.ask}` : '');
  // Its thread's card that leaves fades (threads_close_motion), in either form of the card.
  const rootRef = useRef<HTMLDivElement>(null);
  useLeaveMotion(rootRef, task.id, 'early');
  // A held ask draws only as its thread: not read, or gone, the row draws the item (useHeldAskThread).
  if (!ref || (held && !t)) return null;
  const data = { 'data-task-id': task.id, 'data-thread-id': t?.id ?? ref.id } as const;
  const words = t ? t.ask?.trim() || t.title : ref.ask;
  if (fold.folded) {
    return (
      <AskFoldLine testId="thread-ask-folded" showTestId="thread-ask-show" onShow={fold.show} lead="Waits on you" className="org-alert-folded"
        words={<span className={FOLD_WORDS}>{orgDisplayTitle(task)}<span aria-hidden="true">{' · '}</span><AgentText compact inline {...taskTextSource(task, 'needs')} text={words} shortLinks /></span>} />
    );
  }
  const close = <NoticeClose onClose={onClose ?? fold.fold} label={FOLD_LABEL} testId="thread-ask-close" className="thread-ask-card-close" />;
  // Not read yet, unreadable, or none of its threads waits now: one line of the thread's words.
  if (!t) {
    // Only its own thread's Needs you (askThreadOf) comes here: a held ask returned above.
    return (
      <div ref={rootRef} className="thread-ask-card is-line has-close" data-testid="thread-ask-card" {...data} data-loading={all ? undefined : 'true'}>
        {close}
        {head ? <div className="ask-card-title thread-ask-card-head">{head}</div> : null}
        <AgentText compact inline {...taskTextSource(task, 'needs')} text={ref.ask} shortLinks testId="thread-ask-line" />
      </div>
    );
  }
  // His answer counts as given on the click; a send that did not go brings the row back.
  const answered = onAnswer ?? ((id: string): AnswerSettle => {
    const undo = store ? predictAnswered(store.predictStatus, id, answeredHoldOf(task)) : () => {};
    return (failure) => { if (failure) undo(); };
  });
  // A held ask answered on its thread's card is marked answered in the task's own block too
  // (ask-pages.ts markAskAnswered): the thread stops holding it with his words, and the row would
  // draw the item again, open, until the task's turn moves its status.
  const answeredHeld = (id: string, said?: string): AnswerSettle => {
    const items = task.user_status?.actions ?? [];
    const item = items.find((i) => i.id === id);
    const unmark = item ? markAskAnswered(task.id, item, items, said) : () => {};
    const settle = answered(task.id);
    return (failure) => { if (failure) unmark(); settle(failure); };
  };
  // `seen`: his choice or reply here names every entry the card drew at his press (thread-follow-up-send.ts OnFollowUp).
  const followUp = sessionId ? async (threadId: string, text: string, images?: ImageAttachment[], box?: ThreadBox, _took?: (messageId: string) => void, seen?: readonly AckSeen[], press?: PressRef): Promise<boolean> => {
    const settle = answered(task.id);
    const ok = await threadFollowUp(send, sessionId)(threadId, text, images, box, undefined, seen, press).catch(() => false);
    settle(ok ? undefined : { message: 'Not sent. Try again.' });
    return ok;
  } : null;
  // Others of its threads waiting: the list of them, the task's Threads (not this card again).
  const more = all ? waitingThreads(all, now).filter((w) => w.id !== t.id).length : ref.more;
  return (
    <div ref={rootRef} className="thread-ask-card has-close" data-testid="thread-ask-card" {...data}>
      {close}
      {head ? <div className="ask-card-title thread-ask-card-head">{head}</div> : null}
      <ul className="org-thread-list" {...COVER_LIST_PROPS}>
        <ThreadItem t={t} all={all ?? []} shared={shared} tasks={tasks} state={threads} onFollowUp={followUp}
          name={orgDisplayTitle(task)} now={now} snoozed={snoozedNow(t, now)} owner={task} foldable={false}
          {...(held ? { askSlot: { onAnswer: answeredHeld, ...(tools ? { tools } : {}) } } : {})} />
      </ul>
      {more > 0 && (
        <button type="button" className="btn btn-link btn-sm thread-ask-card-more" data-testid="thread-ask-card-more" {...STAY_LIVE}
          onClick={() => openThread(task.id)}>
          {more} more {more === 1 ? 'thread waits' : 'threads wait'} on you here
        </button>
      )}
    </div>
  );
}
