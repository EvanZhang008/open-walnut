/**
 * The head of the lighter card (threads_light_card): the thread's name, and under it its latest line in grey, which opens the rest
 * (thread-light-details.tsx: its description, where it came from, its tasks, its id). At the right its ··· alone: everything a person can do with the thread as a whole.
 * It says no status: what waits for him says so at its own place, by a dot.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { ContextMenu, type ContextMenuItem } from '@/components/common/ContextMenu';
import { ICON_ARROW_UP, ICON_CHAT, ICON_COLLAPSE, ICON_EYE, ICON_EYE_FILLED, ICON_LINK, ICON_LIST, ICON_MAIL, ICON_MORE, ICON_PENCIL, ICON_SNOOZE } from '@/components/common/Icons';
import { DisclosureButton } from '@/components/controls/Disclosure';
import { useMenuButton } from '@/components/settings/sections/useMenuButton';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { copyTextRobust } from '@/utils/clipboard';
import { STAY_LIVE } from '@/utils/stay-live';
import { snoozeHeld } from './ack-stay';
import { useAckStaysOf } from './ack-stay-store';
import { useCardIds } from './card-ids';
import { useSnoozePicker } from './OrgThreadSnooze';
import { CardStayLabel } from './stay-label';
import { compactMenuItems } from './thread-compact-menu';
import { ThreadTitle } from './thread-words-edit';
import { NewsKey } from './thread-light-news';
import { useCompactMenu } from './useThreadCompact';
import { THREAD_CLOSE_LABEL } from './thread-fold';
import type { OrgThreadsState } from './useOrgThreads';

/** Its Description and tasks, opened in place where no line of the head does it. */
export interface Details { open: boolean; turn: () => void }

/** What the card's menu does; one left out has no row. */
export interface LightTools {
  snooze: { current: string | undefined; to: (until: string) => void };
  details?: Details;
  watch?: { on: boolean; turn: () => void };
  /** Opens the field for the thread at the card's foot; null: one stands there already (thread-light-reply.tsx). Asked as the menu opens. */
  reply?: (() => (() => void) | null) | undefined;
  /** Brings the thread it hangs under into view, by its name; none: it hangs under none that is here. */
  parent?: { title: string; go: (at: HTMLElement) => void } | undefined;
  /** Folds the card to its one line in the list; none: it does not fold. */
  fold?: () => void;
  /** Brings back the newest message he is through with; null: there is none. Asked as the menu opens. */
  unread: () => (() => void) | null;
}

interface Props {
  t: OrgThread;
  /** Where a rename goes; none: the card is read whole elsewhere, so its name is no field. */
  state?: OrgThreadsState | undefined;
  /** Its latest line; none yet: the key says what it opens. */
  line: string | null;
  open: boolean; onOpen: (open: boolean) => void;
  /** The id of what it opens. */
  controls: string;
  tools: LightTools;
}

export function LightHead({ t, state, line, open, onOpen, controls, tools }: Props) {
  const says = useCardIds()(line ?? '').trim(), [rename, setRename] = useState(0);
  // Put aside, or taken by another's write: no answer's row says that, nor has its Undo.
  const aside = useAckStaysOf((m) => snoozeHeld(m, t.id) || !!m.stays.get(t.id)?.gone);
  return (
    <div className="thread-light-head">
      <div className="thread-light-name">
        <ThreadTitle t={t} {...(state ? { state } : {})} rename={rename} />
        <DisclosureButton expanded={open} className="thread-light-latest" data-testid="org-thread-details-key" aria-controls={controls} {...STAY_LIVE} onClick={(e) => { e.stopPropagation(); onOpen(!open); }}>{says ? <span data-testid="org-thread-tldr">{says}</span> : 'Details'}</DisclosureButton>
        {/* One row of the thread's artifacts stands here: <ThreadArtifacts t={t} />. */}
      </div>
      <div className="thread-light-keys">
        <NewsKey thread={t.id} />
        {aside && <span className="thread-light-stay"><CardStayLabel threadId={t.id} /></span>}
        <LightMenu t={t} tools={tools} onRename={state && !t.closed ? () => setRename((x) => x + 1) : null} />
      </div>
    </div>
  );
}

/** What the menu offers, asked as it opens. At module level, so what it holds is no render (useLeanCallback.ts). */
function itemsOf(t: OrgThread, tools: LightTools, onRename: (() => void) | null, openPicker: () => void, compact: ReturnType<typeof useCompactMenu>, /** The menu's key. */ at: () => HTMLElement | null): ContextMenuItem[] {
  const { current, to } = tools.snooze;
  const unread = tools.unread(), reply = tools.reply?.();
  return [
    ...(reply ? [{ key: 'reply', label: 'New request\u2026', icon: ICON_CHAT, title: 'Write about the thread as a whole; it acknowledges none of its answers', onSelect: reply }] : []),
    { key: 'snooze', label: current ? 'Change when it comes back\u2026' : 'Snooze\u2026', icon: ICON_SNOOZE, title: 'Put this thread aside until a time you pick', onSelect: () => openPicker() },
    ...(current ? [{ key: 'unsnooze', label: 'Unsnooze', icon: ICON_SNOOZE, title: 'Bring this thread back now', onSelect: () => to('') }] : []),
    ...(tools.details ? [{ key: 'details', label: tools.details.open ? 'Hide description and tasks' : 'Description and tasks', icon: ICON_LIST, title: 'What this thread is about, where it came from and its tasks', onSelect: tools.details.turn }] : []),
    ...(tools.watch ? [{ key: 'watch', label: tools.watch.on ? 'Stop watching' : 'Keep in Watching', icon: tools.watch.on ? ICON_EYE_FILLED : ICON_EYE, title: tools.watch.on ? 'Take it off your Watching list' : 'Keep it on your Watching list at the top, whatever its state', onSelect: tools.watch.turn }] : []),
    ...(onRename ? [{ key: 'rename', label: 'Rename', icon: ICON_PENCIL, title: 'Give this thread another name', onSelect: onRename }] : []),
    ...(tools.parent ? [{ key: 'parent', label: 'Parent thread', icon: ICON_ARROW_UP, title: `Go to "${tools.parent.title}"`, onSelect: () => { const key = at(); if (key) tools.parent!.go(key); } }] : []),
    // Pasted in Walnut, a thread's id is the link that opens it.
    { key: 'copy-link', label: 'Copy link', icon: ICON_LINK, title: 'Copy what opens this thread, pasted in a chat or a note', onSelect: () => { void copyTextRobust(t.id); } },
    ...(unread ? [{ key: 'unread', label: 'Mark unread', icon: ICON_MAIL, title: 'Bring back the newest message you are done with', onSelect: unread }] : []),
    ...(compact ? compactMenuItems(compact) : []),
    ...(tools.fold ? [{ key: 'fold', label: 'Fold to one line', icon: ICON_COLLAPSE, title: THREAD_CLOSE_LABEL, onSelect: tools.fold }] : []),
  ];
}

export function LightMenu({ t, tools, onRename }: { t: OrgThread; tools: LightTools; onRename: (() => void) | null }) {
  const anchor = useRef<HTMLSpanElement>(null), key = useRef<HTMLButtonElement>(null);
  const button = useLeanCallback(() => key.current, []);
  const { menu, buttonProps, close } = useMenuButton(button);
  const compact = useCompactMenu(), { current, to } = tools.snooze;
  const picker = useSnoozePicker({ title: t.title, current, onSnooze: to, btnRef: key });
  const name = `More for "${t.title}"`;
  // As ThreadCardMenu: a Compact call that did not go is said no longer once he opens the menu, and only as it opens.
  const wasOpen = useRef(false), clearFailed = compact?.clear;
  useEffect(() => { const is = !!menu; if (is && !wasOpen.current) clearFailed?.(); wasOpen.current = is; }, [menu, clearFailed]);
  const items = useMemo(() => (menu ? itemsOf(t, tools, onRename, () => picker.setOpen(true), compact, button) : []), [menu]); // eslint-disable-line react-hooks/exhaustive-deps -- what it offers is asked as it opens
  return (
    <span ref={anchor} className="thread-light-menu" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
      <button ref={key} type="button" className="btn btn-ghost btn-icon" data-testid="org-thread-menu-btn" aria-label={name} title="More" aria-busy={compact?.busy || undefined} {...STAY_LIVE} {...buttonProps}>{ICON_MORE}</button>
      {menu && <ContextMenu point={menu} anchorRef={anchor} ariaLabel={name} testId="org-thread-menu" returnFocus={button()} highlightFirst={menu.keys} onClose={close} items={items} />}
      {picker.node}
    </span>
  );
}
