/**
 * Mounts the window's opener of a clicked thread (ThreadPeek.tsx, experiment threads_ref_cards), loaded
 * with the switch. Inside the window's task list, which its card reads: the app's (ThreadLinkOpener.tsx)
 * and a popped-out chat's (popout/PopoutSession.tsx). A window without one opens a thread in the app.
 */
import { lazy, Suspense } from 'react';
import { useExperimental } from '@/hooks/useExperimental';

const ThreadPeek = lazy(() => import('./ThreadPeek').then((m) => ({ default: m.ThreadPeek })));

export function ThreadPeekHost() {
  return useExperimental('threads_ref_cards') ? <Suspense fallback={null}><ThreadPeek /></Suspense> : null;
}
