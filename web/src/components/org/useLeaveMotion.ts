/**
 * A surface that draws thread cards runs the close motion on its root (experiment
 * threads_close_motion, leave-motion.ts): the Threads lists (OrgThreads: the pane beside a chat,
 * Threads only, the org rail), the card above a chat (TopThread) and a task row's card
 * (ThreadAskCard). tests/web/thread-close-motion-guard.test.ts holds every surface that draws a
 * ThreadItem to it.
 *
 * Call it before the surface's scroll keeper (useThreadsHold): its layout effect puts a card React
 * just removed back in its place in the same commit, so the keeper sees nothing move. `key` names
 * what the root shows (a node, and the view of it when the root draws one of several: the Threads
 * list's cards or its Tree): another one shown starts afresh. Its cards never play a close, and
 * nothing the run kept in the page (a copy that fades, one that stays, the group around one) outlives
 * what it was drawn in: the run is stopped before it reads what React removed in that commit.
 * `order`: when a card leaves the flow (LeaveOrder), named by every surface. Off: nothing is attached. A root that goes whole with its card (the chat's top, a task row's asks)
 * hands its close over as it unmounts (leave-handover.ts). `went`: where the node took a card he
 * reads (a list with the stays on): that card stays, saying so (leave-motion-stay.ts). It returns
 * whether a copy still plays in the root, and `onIdle` is told as the last copy goes: a list that would
 * draw no root once its last card went keeps the root drawn until then.
 */
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { attachLeaveMotion, type LeaveMotion, type LeaveOrder } from './leave-motion';
import type { WentOf } from './leave-motion-stay';
import { handOver, placeOf, type Link } from './leave-handover';

export function useLeaveMotion(ref: RefObject<HTMLElement | null>, key: string, order: LeaveOrder, went?: WentOf | null, onIdle?: () => void): () => boolean {
  // With threads_keys_below nothing fades or glides: a copy of a card that went lay over the words he reads (2026-12-23), and the page stays still.
  const still = useExperimental('threads_keys_below');
  const on = useExperimental('threads_close_motion') && !still;
  const engine = useRef<LeaveMotion | null>(null);
  // Read when a card goes, never at the attach: the latest one the surface drew.
  const wentNow = useRef(went);
  wentNow.current = went;
  const idleNow = useRef(onIdle);
  idleNow.current = onIdle;
  const shown = useRef(key);
  const place = useRef<Link | null>(null);
  useLayoutEffect(() => {
    const root = on ? ref.current : null;
    const was = engine.current;
    if (was && (was.root !== root || shown.current !== key)) {
      // The same surface, on, that drew no root this time: React took the root out with its card.
      if (on && !root && shown.current === key) handOver(was, place.current);
      else was.stop();
      engine.current = null;
    }
    shown.current = key;
    if (!root) return;
    if (engine.current) engine.current.flush();
    else engine.current = attachLeaveMotion(root, { order, went: (id, from) => wentNow.current?.(id, from) ?? null, onIdle: () => idleNow.current?.() });
    place.current = placeOf(root);
  });
  // Run while React still has the root in the page (an unmount's layout cleanup comes before its removal).
  useLayoutEffect(() => () => { if (engine.current) handOver(engine.current); engine.current = null; }, []);
  // Whether a copy of a card that went still plays in the root (read after this hook's commit work).
  return useLeanCallback((): boolean => !!engine.current?.busy(), []);
}
