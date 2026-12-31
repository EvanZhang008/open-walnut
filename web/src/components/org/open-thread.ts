/**
 * Open one thread where it is kept, scrolled to and marked (thread-focus.ts): in its task's Threads view
 * beside its chat, Main's and a lead's too. Only from the Org page itself does theirs open on their node
 * there: from any other page, a link such as a card's Show all must not replace that page and its columns
 * with the Org page. One way for every link to a thread: a chat message's thread line
 * (sessions/reply-thread-line.tsx).
 */
import { useStableNavigate } from '@/hooks/useStableNavigate';
import { keepsThreads } from '@open-walnut/keeps-threads';
import { useTaskStoreActions } from '@/contexts/TasksContext';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useOpenTask } from '@/hooks/useOpenTask';
import { orgNodePath } from '@/apps/mail/mail-route-model';
import { askThreadsView } from '@/components/sessions/session-threads-model';
import { resolveTaskSessionId } from '@/utils/session-status';
import { askThreadFocus, type FocusAt } from './thread-focus';

/** Is the page on show the Org page? */
const onOrgPage = (): boolean => window.location?.pathname === orgNodePath(null);

export function useOpenThread(): (node: string, thread?: string, here?: string, where?: FocusAt) => void {
  const store = useTaskStoreActions();
  const navigate = useStableNavigate();
  const openTask = useOpenTask();
  // No thread: the node's Threads list itself, none of its cards marked. `here`: the Threads view on
  // screen that lists this thread (its node's own, or one of a task below it): the card is brought
  // into view there, and nothing else opens.
  return useLeanCallback((node: string, thread?: string, here?: string, where?: FocusAt) => {
    if (thread && here) { askThreadFocus(here, thread, where); return; }
    if (thread) askThreadFocus(node, thread, where);
    const task = store?.get(node) ?? null;
    // A lead with no session yet has no chat for the view to stand beside: its node, as before.
    if (task?.org_role && keepsThreads(task) && (onOrgPage() || !resolveTaskSessionId(task))) { navigate(orgNodePath(task)); return; }
    askThreadsView(node);
    openTask(node);
  }, [store, navigate, openTask]);
}
