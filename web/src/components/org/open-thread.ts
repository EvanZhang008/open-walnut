/**
 * Open one thread where it is kept, scrolled to and marked (thread-focus.ts): Main's and a lead's on
 * their node of the Org page, any other task's in its Threads view beside its chat. One way for every
 * link to a thread: a chat message's thread line (sessions/reply-thread-line.tsx).
 */
import { useStableNavigate } from '@/hooks/useStableNavigate';
import { keepsThreads } from '@open-walnut/keeps-threads';
import { useTaskStoreActions } from '@/contexts/TasksContext';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useOpenTask } from '@/hooks/useOpenTask';
import { orgNodePath } from '@/apps/mail/mail-route-model';
import { askThreadsView } from '@/components/sessions/session-threads-model';
import { askThreadFocus, type FocusAt } from './thread-focus';

export function useOpenThread(): (node: string, thread?: string, here?: string, where?: FocusAt) => void {
  const store = useTaskStoreActions();
  const navigate = useStableNavigate();
  const openTask = useOpenTask();
  // No thread: the node's Threads list itself, none of its cards marked. `here`: the Threads view on
  // screen that lists this thread (its node's own, or one of a task below it, ThreadsViewSearch.tsx):
  // the card is brought into view there, and nothing else opens. `where`: the request it names (a
  // search hit's), where the new screen opens its page (OrgRequestView.tsx).
  return useLeanCallback((node: string, thread?: string, here?: string, where?: FocusAt) => {
    if (thread && here) { askThreadFocus(here, thread, where); return; }
    if (thread) askThreadFocus(node, thread, where);
    const task = store?.get(node) ?? null;
    if (task?.org_role && keepsThreads(task)) { navigate(orgNodePath(task)); return; }
    askThreadsView(node);
    openTask(node);
  }, [store, navigate, openTask]);
}
