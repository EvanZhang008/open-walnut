/**
 * A conversation's Description and tasks (threads_light_card, By conversation): what the head of the thread's own card opens
 * (thread-light-details.tsx), opened here from the item's "..." and shown in place under its first line.
 */
import { useMemo, type ReactNode } from 'react';
import type { Task } from '@open-walnut/core';
import { useRowDisclosure } from '@/components/sessions/row-disclosure';
import { useStayHeld } from './ConversationStatus';
import { cardDescriptionOf } from './thread-description';
import { LightDetails } from './thread-light-details';
import type { Details } from './thread-light-head';
import { useOtherWriter } from './thread-opener-from';
import { threadOrigin } from './thread-origin';
import type { Conversation } from './thread-time-model';
import type { OrgThreadsState } from './useOrgThreads';

/** What opens it, for the item's menu, and what it shows while open. One item of a thread opens by itself. */
export function useItemDetails(c: Conversation, state: OrgThreadsState, owner: Task | undefined, now: number): { tool: Details; shown: ReactNode } {
  const { t } = c, [open, setOpen] = useRowDisclosure(`thread-details\n${t.id}\n${c.id}`, false);
  const writer = useOtherWriter(t.by, owner?.id), origin = open ? threadOrigin(t, owner?.title ?? '') : null;
  // Held while his press is, as the thread's own card holds it; read shut too, so opened then it has its words.
  const description = useStayHeld(t.id, useMemo(() => cardDescriptionOf(t), [t]));
  return {
    tool: { open, turn: () => setOpen(!open) },
    shown: origin && <LightDetails id={`details-${c.id}`} t={t} state={state} now={now} {...(state.threads ? { all: state.threads } : {})} node={owner?.id} description={description} at={t.updatedAt} writer={writer} moved
      from={<span data-testid="org-thread-from" data-origin={origin.from} title={origin.hover}>{origin.words}</span>} />,
  };
}
