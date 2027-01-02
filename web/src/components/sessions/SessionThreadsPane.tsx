/**
 * A task's Threads beside its chat (the session split view 'threads'): the user's own requests to
 * it, one thread per subject, the same view and state Main and the leads keep on the Org page
 * (OrgThreads, useOrgThreads), and theirs too when a card in their own chat opens them here. Any task other than Main or a lead keeps them only once
 * they are turned on in its ⋮ menu (Task.threads_on, src/core/org/keeps-threads.ts): off by default,
 * so a task's messages are filed as threads only by an explicit choice.
 */
import { useMemo, useState, type ReactNode } from 'react';
import type { Task } from '@open-walnut/core';
import { useTaskStoreActions } from '@/contexts/TasksContext';
import { useSessionSend } from '@/hooks/useSessionSend';
import { threadFollowUp } from '@/components/org/thread-follow-up-send';
import { OrgThreads } from '@/components/org/OrgThreads';
import { useOrgThreads } from '@/components/org/useOrgThreads';
import { useThreadAsked } from '@/components/org/thread-focus';
import { SessionCardStream } from '@/components/org/card-stream-provider';
import { setTaskThreads } from './session-threads-model';
import { FitButton, HeaderFitMore, useHeaderFit } from '@/components/common/HeaderFit';
import { ICON_CLOSE, ICON_EYE_OFF } from '@/components/common/Icons';
import { ChatBeside } from '@/components/org/thread-chat-beside';
import { ThreadsSearchHost, ThreadsSearchKey, ThreadsSearchRow } from '@/components/org/ThreadsViewSearch';
import { useThreadsViewSearch } from '@/components/org/useThreadsViewSearch';
import { useExperimental } from '@/hooks/useExperimental';
import { useKeptWaiting } from '@/hooks/useKeptWaiting';
import { KEPT_WORDS } from '@/api/kept-writes';
import '@/styles/session-threads.css';

export function SessionThreadsPane({ task, sessionId, barRightSlot, onShowChat, onClose }: {
  task: Task;
  sessionId: string;
  /** Chat segment of the full-width bar (see SessionFileExplorer.barRightSlot). */
  barRightSlot?: ReactNode;
  /** The panel's own switch to the chat, which this view covers on a phone and whenever the chat is put away. */
  onShowChat: () => void;
  /** Main's or a lead's, opened from a card in its chat: no chip in the header closes this view, so its bar does. Theirs are no switch of this view's. */
  onClose?: () => void;
}) {
  // Read here, not by the panel: a read of the threads draws this pane, never the whole panel and its chat.
  const threads = useOrgThreads(task.id, true, { asked: useThreadAsked(task.id) });
  const { send } = useSessionSend(sessionId, { sendOnly: true });
  const store = useTaskStoreActions();
  const [failed, setFailed] = useState(false);
  const asRequests = useExperimental('threads_request_response');
  const light = useExperimental('threads_light_card');
  const kept = useKeptWaiting();
  const barRef = useHeaderFit();
  // Search inside this view (threads_search): its field under the bar (on a phone, behind the bar's key), its hits over the list.
  const search = useThreadsViewSearch(task.id, threads.threads);
  // "3 min ago" stays true by the list's own minute clock (minute-clock.ts), which draws the list alone.
  const followUp = useMemo(() => threadFollowUp(send, sessionId), [send, sessionId]);
  const turnOff = async () => {
    setFailed(false);
    // The panel closes this view once the task reads off (SessionPanel's threads effect).
    if (!(await setTaskThreads(task.id, false, store))) setFailed(true);
  };
  return (
    <div className="session-threads-pane" data-testid="session-threads-pane" data-threads-node={task.id}>
      <div className="session-threads-bar" ref={barRef} data-fit-header="">
        <span className="split-bar-title session-threads-bar-title" data-fit-title="">Threads</span>
        <span className="session-threads-bar-sub" data-fit-sub="">{kept ? KEPT_WORDS : asRequests ? 'One thread per subject' : 'Your requests to this task, one per subject'}</span>
        <div className="session-threads-bar-right" data-fit-actions="">
          {failed && <span className="session-threads-error" role="alert">Did not save. Try again.</span>}
          <ThreadsSearchKey search={search} />
          {onClose
            ? <FitButton icon={ICON_CLOSE} label="Close" onClick={onClose} data-testid="session-threads-close" title="Close: back to the chat alone" />
            : <FitButton icon={ICON_EYE_OFF} label="Turn off" onClick={() => void turnOff()} data-testid="session-threads-off"
            title="Turn off: stop filing your messages to this task as threads" />}
          <HeaderFitMore />
          {barRightSlot}
        </div>
      </div>
      <ThreadsSearchRow search={search} />
      <ThreadsSearchHost search={search}>
        <div className={`session-threads-body${light ? ' is-light' : ''}`}>
          {/* The words its session writes for a thread show on that card as they come (threads_card_stream). */}
          <SessionCardStream sessionId={sessionId}>
            {/* The user's bubble shows its message in the chat, beside this view or under it (thread-chat-beside.ts). */}
            <ChatBeside.Provider value={onShowChat}><OrgThreads name={task.title} owner={task} state={threads} onFollowUp={followUp} place="chat-pane" /></ChatBeside.Provider>
          </SessionCardStream>
        </div>
      </ThreadsSearchHost>
    </div>
  );
}
