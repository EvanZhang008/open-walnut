/**
 * A surface that draws thread cards runs the close motion on its root (experiment
 * threads_close_motion, leave-motion.ts): the Threads lists (OrgThreads: the pane beside a chat,
 * Threads only, the org rail), the card above a chat (TopThread) and a task row's card
 * (ThreadAskCard). tests/web/thread-close-motion-guard.test.ts holds every surface that draws a
 * ThreadItem to it.
 *
 * Call it before the surface's scroll keeper (useThreadsHold): its layout effect puts a card React
 * just removed back in its place in the same commit, so the keeper sees nothing move. `key` names
 * what the root shows (a node): another one shown starts afresh, and its cards never play a close.
 * Off: nothing is attached.
 */
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { useExperimental } from '@/hooks/useExperimental';
import { attachLeaveMotion, type LeaveMotion } from './leave-motion';

export function useLeaveMotion(ref: RefObject<HTMLElement | null>, key = ''): void {
  const on = useExperimental('threads_close_motion');
  const engine = useRef<LeaveMotion | null>(null);
  const shown = useRef(key);
  useLayoutEffect(() => {
    const root = on ? ref.current : null;
    const was = engine.current;
    if (was && (was.root !== root || shown.current !== key)) { was.stop(); engine.current = null; }
    shown.current = key;
    if (!root) return;
    if (engine.current) engine.current.flush();
    else engine.current = attachLeaveMotion(root);
  });
  useLayoutEffect(() => () => { engine.current?.stop(); engine.current = null; }, []);
}
