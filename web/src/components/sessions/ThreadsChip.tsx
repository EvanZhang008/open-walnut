/**
 * The chat's Threads chip: a press shows the task's Threads beside the chat. It counts the threads that show for him, and while the
 * list is away it has the red dot when one he watches (experiment threads_watch_bar) has something new, so he need not keep the
 * list open to monitor one. The list's own bar says which one it is (org/ThreadWatchBar.tsx).
 *
 * Drawn by itself: a read of the threads draws this chip, never the panel's body (threads-of-chat.tsx).
 */
import { useSyncExternalStore } from 'react';
import type { OrgThreadsState } from '@/components/org/useOrgThreads';
import { useOrgThreadsShown, useThreadsSource } from '@/components/org/useOrgThreads';
import { useCardIds } from '@/components/org/card-ids';
import { useWatchBar } from '@/components/org/ThreadWatchBar';
import { useWatchedThreads } from '@/components/org/useWatchedThreads';
import { hasWatchNews } from '../../../../src/core/org/thread-watch-news';
import { HEADER_TOOL_CLASS } from './header-record-gate';

const SAYS = 'Your requests to this task, one thread per subject, beside the chat';
/** The chip only reads: it opens the list, and the list writes. */
const READS: OrgThreadsState['update'] = async () => false;

export function ThreadsChip({ taskId, pressed, hidden, onPress }: { /** None: its threads are not read yet. */ taskId: string | undefined; pressed: boolean; hidden: 'true' | 'false' | undefined; onPress: () => void }) {
  const shown = useOrgThreadsShown(taskId), named = useCardIds(), bar = useWatchBar();
  const source = useThreadsSource(taskId, !!taskId);
  const threads = useSyncExternalStore(source.subscribe, source.get);
  // The list open beside the chat has the dot on the thread's own name.
  const news = useWatchedThreads(taskId, bar && !pressed, { threads, update: READS }).threads.filter(hasWatchNews);
  const what = news.length === 1 ? `New on a thread you watch: ${named(news[0]!.title)}` : news.length ? `New on ${news.length} threads you watch` : '';
  return (
    <button type="button" className={`${HEADER_TOOL_CLASS} session-threads-chip`} aria-pressed={pressed} onClick={onPress} title={what || SAYS} data-testid="session-threads-chip" data-header-id="threads" data-hidden={hidden} data-news={what ? '' : undefined}>
      Threads{shown > 0 && <span className="badge badge-count badge-accent session-action-chip-count" data-testid="session-threads-chip-count">{shown}</span>}
      {what && <span className="session-threads-news task-unread-dot" data-testid="session-threads-news" role="img" aria-label={what} />}
    </button>
  );
}
