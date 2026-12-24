/**
 * A thread card box's "..." at the bottom right of the box (threads_card_boxes, thread-card-boxes.tsx):
 * the app's shared menu (ContextMenu under its button, placed by useMenuPlacement, opening upward into
 * the box's free space when there is room), with Show in chat and, for a box of his words, Split out
 * (today's Split out, moved here): one row per message of his in the box, named by its first words
 * when there are two or more (the split op takes one message; thread-card-boxes-model.ts splitItemsOf).
 * A box of the node's own words has no Split out. With threads_keys_below, a message that asks him to read it
 * or to decide has Snooze 10 min, and one put aside End snooze (conversation-status.ts boxSnoozeOf; its foot says until when).
 */
import { useMemo, useRef } from 'react';
import { ContextMenu, type ContextMenuItem } from '@/components/common/ContextMenu';
import { useMenuButton } from '@/components/settings/sections/useMenuButton';
import { ICON_MORE, ICON_SNOOZE } from '@/components/common/Icons';
import { useLeanCallback } from '@/hooks/useLeanCallback';

const ICON_CHAT = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2.5 2.5h11v8.5H6l-3.5 3V2.5z" /></svg>;
const ICON_SPLIT = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 12.5V3.5" /><polyline points="4.5 7 8 3.5 11.5 7" /><path d="M3 13.5h10" /></svg>;

const ICON_APART = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2.5" y="2.5" width="11" height="4" rx="1.2" /><rect x="2.5" y="9.5" width="11" height="4" rx="1.2" /></svg>;

export interface BoxSplit { key: string; label: string; onSelect: () => void }
/** Puts the box's message aside, or brings it back while it is (`waits`). `soon`: it cannot yet, its message has no id (conversation-status.ts boxSnoozeSoon): no row, the key's place alone. */
export interface BoxSnooze { waits: boolean; onSelect: () => void; soon?: true }
/** What a menu with nothing in it stands as: its `key`, off, or the `room` of one that has not come yet, unseen (as LiveRoom, card-live-words.tsx). */
export type BoxMenuPlace = 'key' | 'room';
/** What a box's Snooze alone makes of its menu. Pure. */
export const menuPlaceOf = (snooze: BoxSnooze | null): BoxMenuPlace | null => (!snooze ? null : snooze.soon ? 'room' : 'key');

/** The menu's rows. Pure. */
export function boxMenuItems(onShow: (() => void) | null, splits: readonly BoxSplit[], regroups: readonly BoxSplit[] = [], snooze: BoxSnooze | null = null): ContextMenuItem[] {
  return [
    // Only with the chat on screen beside the card (thread-chat-beside.ts).
    ...(onShow ? [{ key: 'show-in-chat', label: 'Show in chat', icon: ICON_CHAT, title: 'Show this message in the chat', onSelect: onShow }] : []),
    ...(!snooze || snooze.soon ? [] : snooze.waits
      ? [{ key: 'end-snooze', label: 'End snooze', icon: ICON_SNOOZE, title: 'Bring this message back now', onSelect: snooze.onSelect }]
      : [{ key: 'snooze', label: 'Snooze 10 min', icon: ICON_SNOOZE, title: 'Put this message aside: it comes back in 10 minutes', onSelect: snooze.onSelect }]),
    // threads_request_response: a question the agent joined to an earlier one, a Request of its own, or back (RequestCard.tsx).
    ...regroups.map((x) => ({ key: `regroup-${x.key}`, label: x.label, icon: ICON_APART, title: 'Stays in this thread, with its answers', onSelect: x.onSelect })),
    ...splits.map((x) => ({ key: `split-out-${x.key}`, label: x.label, icon: ICON_SPLIT, title: 'This message is about something else: make it its own thread', onSelect: x.onSelect })),
  ];
}

export function CardBoxMenu({ label, onShow, splits, regroups, snooze = null, off }: { /** Nothing in it any more: what stands in its place, off. */ off?: BoxMenuPlace | null; label: string; onShow: (() => void) | null; splits: readonly BoxSplit[]; regroups?: readonly BoxSplit[]; snooze?: BoxSnooze | null }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const button = useLeanCallback(() => anchor.current?.querySelector<HTMLButtonElement>('button') ?? null, []);
  const { menu, buttonProps, close } = useMenuButton(button);
  const items = useMemo(() => (menu ? boxMenuItems(onShow, splits, regroups, snooze) : []), [menu, onShow, splits, regroups, snooze]);
  const room = (off === 'room' || !!snooze?.soon) && !onShow && !splits.length && !regroups?.length;
  return (
    <span ref={anchor} className="org-thread-box-menu" onPointerDown={(e) => e.stopPropagation()}>
      <button type="button" className="btn btn-sm btn-ghost btn-icon org-thread-box-more" data-testid="org-thread-box-more" disabled={!!off || room} {...(room ? { tabIndex: -1, 'aria-hidden': true, 'data-live-room': '', style: { visibility: 'hidden' } } : { 'aria-label': label, title: 'More', ...buttonProps })}>
        {ICON_MORE}
      </button>
      {menu && (
        <ContextMenu point={menu} anchorRef={anchor} preferSide="up" ariaLabel={label} testId="org-thread-box-menu" returnFocus={button()} highlightFirst={menu.keys} onClose={close} items={items} />
      )}
    </span>
  );
}
