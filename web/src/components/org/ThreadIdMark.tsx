/**
 * A thread's id on its card, for a developer who keeps the lines Walnut hides on screen (Settings >
 * Advanced, useShowHiddenLines; 2026-11-29: the user asked to see each thread's id on the thread
 * itself, so the id a card line in a reply names can be matched to a card). The full id in the
 * card's smallest muted type. A click jumps to that thread (2026-11-30, the user: the click should
 * jump, not copy): the Threads of the node that holds it, scrolled to it (useOpenThread), or, where
 * the caller knows better (a chat's own link), its `open`. The text stays selectable for copying.
 * It never reaches the card under it, so it opens or folds nothing else. Off, it renders nothing
 * and the cards look as they always did.
 *
 * Mounted at the end of a thread card's first line (OrgThreads ThreadCard's meta, PoppedThreadCard's
 * title line; the top of a chat draws those same cards) and on the filed line under his message
 * (sessions/hidden-card-lines.tsx, `always`: that line shows only with the switch on).
 * tests/web/hidden-card-lines-guard.test.ts fails on a thread card kind without it.
 */
import { THREAD_GONE_HINT } from '@/utils/thread-link-facts';
import { useContext, type KeyboardEvent, type MouseEvent } from 'react';
import { CopyableId } from '@/components/common/CopyableId';
import { useShowHiddenLines } from '@/hooks/useShowHiddenLines';
import { useOpenThread } from './open-thread';
import { SeenElsewhere } from './thread-origin';
import '@/styles/org-threads.css';
import { STAY_LIVE } from '@/utils/stay-live';

const keep = (e: MouseEvent | KeyboardEvent) => e.stopPropagation();

export function ThreadIdMark({ id, node, open, gone = false, lead = false, always = false }: {
  id: string;
  /** The node whose Threads keep this thread: a click opens them at it. */
  node?: string;
  /** How a click opens it where the caller has its own way (a chat's thread link). */
  open?: () => void;
  /** The thread is no longer kept: the id is inert and says so. */
  gone?: boolean;
  /** Put " \u00b7 " before it, as the pieces of a line of text are joined (the filed line). */
  lead?: boolean;
  /** Shown whatever the switch says (a place that shows only with it on). */
  always?: boolean;
}) {
  const on = useShowHiddenLines();
  const openThread = useOpenThread();
  const elsewhere = useContext(SeenElsewhere);
  if (!on && !always) return null;
  // On a card read away from its task (ThreadRefCard.tsx) the thread is open here already: its id copies.
  const jump = open ?? (node && !elsewhere ? () => openThread(node, id) : undefined);
  return (
    <>
      {lead && ' \u00b7 '}
      <span className="org-thread-id" data-testid="org-thread-id" {...STAY_LIVE} onClick={keep} onKeyDown={keep}>
        <CopyableId id={id} label="" onOpen={jump} openOff={gone}
          title={jump ? (gone ? THREAD_GONE_HINT : 'Open this thread') : 'Copy this thread\'s id'} />
      </span>
    </>
  );
}
