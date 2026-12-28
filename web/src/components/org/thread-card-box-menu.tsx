/**
 * A thread card box's "..." at the bottom right of the box (threads_card_boxes, thread-card-boxes.tsx):
 * the app's shared menu (ContextMenu under its button, placed by useMenuPlacement, opening upward into
 * the box's free space when there is room), with Show in chat. With threads_keys_below, a message that asks him to read it
 * or to decide has Snooze 10 min, one he acknowledged Mark unread, whenever that was, and one put aside End snooze (conversation-status.ts boxSnoozeOf; its foot says until when).
 */
import { createContext, useContext, useMemo, useRef, useState } from 'react';
import { ContextMenu, type ContextMenuItem } from '@/components/common/ContextMenu';
import { useMenuButton } from '@/components/settings/sections/useMenuButton';
import { ICON_COPY, ICON_MAIL, ICON_MORE, ICON_SNOOZE } from '@/components/common/Icons';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { copyTextRobust } from '@/utils/clipboard';
import { STAY_LIVE } from '@/utils/stay-live';
import { SnoozeLonger } from './thread-light-snooze';

const ICON_CHAT = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2.5 2.5h11v8.5H6l-3.5 3V2.5z" /></svg>;

/** Puts the box's message aside, or brings it back while it is (`waits`). `soon`: it cannot yet, its message has no id (conversation-status.ts boxSnoozeSoon): no row, the key's place alone. */
export interface BoxSnooze { waits: boolean; onSelect: () => void; soon?: true; /** Until a time he picks (the lighter card's "Snooze longer"). */ later?: (until: string) => void }
/** What a menu with nothing in it stands as: its `key`, off, or the `room` of one that has not come yet, unseen (as LiveRoom, card-live-words.tsx). */
export type BoxMenuPlace = 'key' | 'room';
/** What a box's Snooze alone makes of its menu. Pure. */
export const menuPlaceOf = (snooze: BoxSnooze | null): BoxMenuPlace | null => (!snooze ? null : snooze.soon ? 'room' : 'key');

/** What the card around a message adds to the menu of each message on it, asked as the menu opens (the chat's lighter card: Copy, Rename). */
export const CardMenuRows = createContext<(() => ContextMenuItem[]) | null>(null);

/** The menu's rows. Pure. */
export function boxMenuItems(onShow: (() => void) | null, snooze: BoxSnooze | null = null, onUnread: (() => void) | null = null, copy: string | null = null, onLonger: (() => void) | null = null): ContextMenuItem[] {
  return [
    // Only where there is a way from the card to the chat (thread-chat-beside.ts).
    ...(onShow ? [{ key: 'show-in-chat', label: 'Show in chat', icon: ICON_CHAT, title: 'Show this message in the chat', onSelect: onShow }] : []),
    ...(onUnread ? [{ key: 'unread', label: 'Mark unread', icon: ICON_MAIL, title: 'Bring this message back as one you have not read', onSelect: onUnread }] : []),
    ...(!snooze || snooze.soon ? [] : snooze.waits
      ? [{ key: 'end-snooze', label: 'End snooze', icon: ICON_SNOOZE, title: 'Bring this message back now', onSelect: snooze.onSelect }]
      : [{ key: 'snooze', label: 'Snooze 10 min', icon: ICON_SNOOZE, title: 'Put this message aside: it comes back in 10 minutes', onSelect: snooze.onSelect },
        ...(onLonger ? [{ key: 'snooze-longer', label: 'Snooze longer\u2026', icon: ICON_SNOOZE, title: 'Put this message aside until a time you pick', onSelect: onLonger }] : [])]),
    ...(copy ? [{ key: 'copy', label: 'Copy', icon: ICON_COPY, title: 'Copy the words of this message', onSelect: () => { void copyTextRobust(copy); } }] : []),
  ];
}

export function CardBoxMenu({ label, onShow, snooze = null, onUnread = null, copy = null, live, off }: { /** Its words, to copy. */ copy?: string | null; /** Brings back a message he acknowledged. */ onUnread?: (() => void) | null; /** It works on a card his press greyed too. */ live?: boolean; /** Nothing in it any more: what stands in its place, off. */ off?: BoxMenuPlace | null; label: string; onShow: (() => void) | null; snooze?: BoxSnooze | null }) {
  const anchor = useRef<HTMLSpanElement>(null), key = useRef<HTMLButtonElement>(null);
  // Kept once it opened: it says why a time was not taken.
  const [longer, setLonger] = useState(0), later = snooze?.later;
  const button = useLeanCallback(() => anchor.current?.querySelector<HTMLButtonElement>('button') ?? null, []);
  const { menu, buttonProps, close } = useMenuButton(button);
  const rows = useContext(CardMenuRows);
  const items = useMemo(() => (menu ? [...boxMenuItems(onShow, snooze, onUnread, copy, later ? () => setLonger((n) => n + 1) : null), ...(rows?.() ?? [])] : []), [menu, onShow, snooze, onUnread, copy, rows]);
  const room = (off === 'room' || !!snooze?.soon) && !onShow && !onUnread && !rows;
  return (
    <span ref={anchor} className="org-thread-box-menu" onPointerDown={(e) => e.stopPropagation()}>
      <button ref={key} type="button" className="btn btn-sm btn-ghost btn-icon org-thread-box-more" data-testid="org-thread-box-more" disabled={(!!off && !rows) || room} {...(room ? { tabIndex: -1, 'aria-hidden': true, 'data-live-room': '', style: { visibility: 'hidden' } } : { 'aria-label': label, title: 'More', ...(live ? STAY_LIVE : {}), ...buttonProps })}>
        {ICON_MORE}
      </button>
      {menu && (
        <ContextMenu point={menu} anchorRef={anchor} preferSide="up" ariaLabel={label} testId="org-thread-box-menu" returnFocus={button()} highlightFirst={menu.keys} onClose={close} items={items} />
      )}
      {longer > 0 && later && <SnoozeLonger btnRef={key} opens={longer} onSnooze={later} />}
    </span>
  );
}
