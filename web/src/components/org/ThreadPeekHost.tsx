/**
 * Mounts the window's opener of a clicked thread (ThreadPeek.tsx, experiment threads_ref_cards), loaded
 * with the switch, and the card of a watched thread opened from the bar (WatchedCard.tsx, experiment threads_watch_bar). Inside the window's task list, which its card reads: the app's (ThreadLinkOpener.tsx)
 * and a popped-out chat's (popout/PopoutSession.tsx). A window without one opens a thread in the app.
 */
import { lazy, Suspense } from 'react';
import { useExperimental } from '@/hooks/useExperimental';

const ThreadPeek = lazy(() => import('./ThreadPeek').then((m) => ({ default: m.ThreadPeek })));

const WatchedCard = lazy(() => import('./WatchedCard').then((m) => ({ default: m.WatchedCard })));

export function ThreadPeekHost() {
  const peek = useExperimental('threads_ref_cards'), watched = useExperimental('threads_watch_bar');
  return peek || watched ? <Suspense fallback={null}>{peek && <ThreadPeek />}{watched && <WatchedCard />}</Suspense> : null;
}
