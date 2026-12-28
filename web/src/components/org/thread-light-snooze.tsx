/**
 * Snooze of one answer on the lighter card (threads_light_card), in its "..." on the Threads page and in the chat: 10 minutes,
 * or "Snooze longer...", which opens the whole thread's own list and picker (OrgThreadSnooze.tsx useSnoozePicker) from the same key.
 */
import { useEffect, type RefObject } from 'react';
import { REPLY_SNOOZE, type OrgThread } from '@/api/org-threads';
import { useSnoozePicker } from './OrgThreadSnooze';
import type { BoxSnooze } from './thread-card-box-menu';
import type { CardLeave } from './useLeaveCard';

interface Kept { id?: string; text: string; snoozed?: { until: string } }

/** The reply `id` of `t` as the thread keeps it: its words are what the server holds a Snooze to. Pure. */
export function keptReply(t: OrgThread, id: string): Kept | undefined {
  const opener = t.opener as (Kept & { replies?: Kept[] }) | undefined;
  if (opener?.id === id) return opener;
  return [...(t.messages as Array<{ replies?: Kept[] }>), opener].flatMap((from) => from?.replies ?? []).find((r) => r.id === id);
}

/** Puts the answer `id` aside, or brings it back while it is (`status` wait); none: it is not his to read now. `box`: the box his press is said in. */
export function answerSnooze(t: OrgThread, leave: CardLeave, id: string | undefined, status: string | undefined, box = id): BoxSnooze | null {
  const waits = status === 'wait', words = id && keptReply(t, id)?.text;
  if (!id || !words || (!waits && status !== 'read')) return null;
  const put = (until: string | null) => void leave.patch({ snooze_replies: [until ? { id, for: until, words } : { id, for: null }] }, box);
  return { waits, onSelect: () => put(waits ? null : REPLY_SNOOZE), later: put };
}

/** The picker of the menu's key (`btnRef`), opened by each press of its row (`opens`, counted from 1). */
export function SnoozeLonger({ btnRef, opens, onSnooze }: { btnRef: RefObject<HTMLButtonElement | null>; opens: number; onSnooze: (until: string) => void }) {
  const { setOpen, node } = useSnoozePicker({ title: 'this answer', current: undefined, onSnooze, btnRef });
  useEffect(() => setOpen(true), [opens, setOpen]);
  return <>{node}</>;
}
