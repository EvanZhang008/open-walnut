/**
 * The head of the lighter card (threads_light_card): the thread's name, how many of its decisions wait (a press goes to the
 * first), and its latest line, which opens the rest (thread-light-details.tsx: its description, where it came from, its tasks). At the right
 * the word of a thread that asks nothing now, and its ··· (Snooze, Keep in Watching, Rename, Copy link, Mark unread). A thread
 * that needs him says so on the messages that do, never here.
 */
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { ContextMenu, type ContextMenuItem } from '@/components/common/ContextMenu';
import { ICON_ARROW_DOWN, ICON_CHAT, ICON_EYE, ICON_EYE_FILLED, ICON_LINK, ICON_LIST, ICON_MAIL, ICON_MORE, ICON_PENCIL, ICON_SNOOZE } from '@/components/common/Icons';
import { DisclosureButton } from '@/components/controls/Disclosure';
import { useMenuButton } from '@/components/settings/sections/useMenuButton';
import { RouteShownSignalContext } from '@/contexts/RouteShownContext';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { copyTextRobust } from '@/utils/clipboard';
import { STAY_LIVE } from '@/utils/stay-live';
import { STATUS5_WORDS } from '../../../../src/core/org/status-words';
import { snoozeHeld } from './ack-stay';
import { useAckStaysOf } from './ack-stay-store';
import { useCardIds } from './card-ids';
import { useSnoozePicker } from './OrgThreadSnooze';
import { CardStayLabel } from './stay-label';
import { goToDecision } from './thread-focus';
import { compactMenuItems } from './thread-compact-menu';
import { ThreadTitle } from './thread-words-edit';
import { useAsksOn } from './thread-light-count';
import { NewsKey } from './thread-light-news';
import { useWaiting } from './useNewsLater';
import { useCompactMenu } from './useThreadCompact';
import { useWatchBar, WatchKey } from './ThreadWatchBar';
import type { OrgThreadsState } from './useOrgThreads';

/** Its Description and tasks, opened in place where no line of the head does it. */
export interface Details { open: boolean; turn: () => void }

/** What the card's menu does; one left out has no row. */
export interface LightTools {
  snooze: { current: string | undefined; to: (until: string) => void };
  details?: Details;
  watch?: { on: boolean; turn: () => void };
  /** Opens "Reply to thread" at the card's foot, on a card whose foot has no key for it (thread-light-reply.tsx). */
  reply?: (() => void) | undefined;
  /** Brings back the newest message he is through with; null: there is none. Asked as the menu opens. */
  unread: () => (() => void) | null;
}

interface Props {
  t: OrgThread;
  /** Where a rename goes; none: the card is read whole elsewhere, so its name is no field. */
  state?: OrgThreadsState | undefined;
  /** Its latest line; none yet: the key says what it opens. */
  line: string | null;
  /** It needs him: his messages say so, so its head has no word. */
  needs: boolean;
  word: string;
  /** When it last changed, in the view that is ordered by it. */
  ago?: ReactNode;
  open: boolean; onOpen: (open: boolean) => void;
  /** The id of what it opens. */
  controls: string;
  tools: LightTools;
}

export function LightHead({ t, state, line, needs, word, ago, open, onOpen, controls, tools }: Props) {
  const inBar = useWatchBar(), says = useCardIds()(line ?? '').trim(), [rename, setRename] = useState(0);
  const held = useAckStaysOf((m) => m.stays.has(t.id));
  // Put aside, or taken by another's write: no answer's row says that, nor has its Undo.
  const aside = useAckStaysOf((m) => snoozeHeld(m, t.id) || !!m.stays.get(t.id)?.gone);
  const late = useWaiting(t.id), news = late.n > 0;
  const { decide, read } = useAsksOn(t), n = Math.max(0, decide - late.over), through = held && !decide && !read;
  // Nothing on it is his after his press: the word it has when it is drawn anew, at once; that its press left him something, only its messages say.
  const stands = through && word === STATUS5_WORDS.read ? '' : word, right = needs && !through ? '' : [tools.watch?.on && !inBar ? 'Watching' : '', stands].filter(Boolean).join(' \u00b7 ');
  const just = useJustNow(held, decide + read > 0);
  return (
    <div className="thread-light-head">
      <div className="thread-light-name">
        <ThreadTitle t={t} {...(state ? { state } : {})} rename={rename} {...(inBar && state && !t.closed ? { after: <WatchKey t={t} state={state} /> } : {})} />
        <ToDecide n={n} keep={held || news} of=".org-thread" says={aside ? '' : stands} />
        <DisclosureButton expanded={open} className="thread-light-latest" data-testid="org-thread-details-key" aria-controls={controls} {...STAY_LIVE} onClick={(e) => { e.stopPropagation(); onOpen(!open); }}>{says ? <span data-testid="org-thread-tldr">{says}</span> : 'Details'}</DisclosureButton>
      </div>
      <div className="thread-light-keys">
        {ago && <span className="thread-light-ago">{ago}</span>}
        <NewsKey thread={t.id} />
        {aside && <span className="thread-light-stay"><CardStayLabel threadId={t.id} /></span>}
        <span hidden={aside} className={`thread-light-word${just ? ' is-just' : ''}`} data-testid="org-thread-state-word" aria-live="polite">{right}</span>
        <LightMenu t={t} tools={tools} onRename={state && !t.closed ? () => setRename((x) => x + 1) : null} />
      </div>
    </div>
  );
}

/** What `held`, a press of his, left with nothing for him (`asks`), till he leaves the page: what the press took keeps its room so long, and he comes back to the card with none. */
function useJustNow(held: boolean, asks: boolean): boolean {
  const [left, setLeft] = useState(false), shown = useContext(RouteShownSignalContext);
  if (left && (!held || asks)) setLeft(() => false);
  const just = held && !asks && !left, is = useRef(just);
  useLayoutEffect(() => { is.current = just; });
  useEffect(() => shown?.watch((here) => { if (!here && is.current) setLeft(() => true); }), [shown]);
  return just;
}

/** "1 to decide": a press goes to the first of them in the card (`of`). One he answers keeps its room while he looks (`keep`): the line beside it stays where it is, and on a narrow card what the card is now (`says`) stands in it. */
export function ToDecide({ n, keep, of, says }: { n: number; keep: boolean; of: string; says?: string }) {
  const had = useRef(0), just = useJustNow(keep, n > 0);
  if (n || !just) had.current = n;
  if (!had.current) return null;
  return (<>
    <button type="button" className="btn btn-link btn-sm btn-link-strong thread-light-wait" data-testid="org-thread-to-decide" title="Go to it" {...(n ? {} : { style: { visibility: 'hidden' }, tabIndex: -1, 'aria-hidden': true })}
      onClick={(e) => { e.stopPropagation(); goToDecision(e.currentTarget.closest<HTMLElement>(of)); }}>{n || had.current} to decide <span className="wn-text-icon" aria-hidden="true">{ICON_ARROW_DOWN}</span></button>
    {!n && says && <span className="thread-light-just" data-testid="org-thread-just-word">{says}</span>}
  </>);
}

/** What the menu offers, asked as it opens. At module level, so what it holds is no render (useLeanCallback.ts). */
function itemsOf(t: OrgThread, tools: LightTools, onRename: (() => void) | null, openPicker: () => void, compact: ReturnType<typeof useCompactMenu>): ContextMenuItem[] {
  const { current, to } = tools.snooze;
  const unread = tools.unread();
  return [
    ...(tools.reply ? [{ key: 'reply', label: 'Reply to thread\u2026', icon: ICON_CHAT, title: 'Write about the thread as a whole; it acknowledges none of its answers', onSelect: tools.reply }] : []),
    { key: 'snooze', label: current ? 'Change when it comes back\u2026' : 'Snooze\u2026', icon: ICON_SNOOZE, title: 'Put this thread aside until a time you pick', onSelect: () => openPicker() },
    ...(current ? [{ key: 'unsnooze', label: 'Unsnooze', icon: ICON_SNOOZE, title: 'Bring this thread back now', onSelect: () => to('') }] : []),
    ...(tools.details ? [{ key: 'details', label: tools.details.open ? 'Hide description and tasks' : 'Description and tasks', icon: ICON_LIST, title: 'What this thread is about, where it came from and its tasks', onSelect: tools.details.turn }] : []),
    ...(tools.watch ? [{ key: 'watch', label: tools.watch.on ? 'Stop watching' : 'Keep in Watching', icon: tools.watch.on ? ICON_EYE_FILLED : ICON_EYE, title: tools.watch.on ? 'Take it off your Watching list' : 'Keep it on your Watching list at the top, whatever its state', onSelect: tools.watch.turn }] : []),
    ...(onRename ? [{ key: 'rename', label: 'Rename', icon: ICON_PENCIL, title: 'Give this thread another name', onSelect: onRename }] : []),
    // Pasted in Walnut, a thread's id is the link that opens it.
    { key: 'copy-link', label: 'Copy link', icon: ICON_LINK, title: 'Copy what opens this thread, pasted in a chat or a note', onSelect: () => { void copyTextRobust(t.id); } },
    ...(unread ? [{ key: 'unread', label: 'Mark unread', icon: ICON_MAIL, title: 'Bring back the newest message you are done with', onSelect: unread }] : []),
    ...(compact ? compactMenuItems(compact) : []),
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
  const items = useMemo(() => (menu ? itemsOf(t, tools, onRename, () => picker.setOpen(true), compact) : []), [menu]); // eslint-disable-line react-hooks/exhaustive-deps -- what it offers is asked as it opens
  return (
    <span ref={anchor} className="thread-light-menu" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
      <button ref={key} type="button" className="btn btn-ghost btn-icon" data-testid="org-thread-menu-btn" aria-label={name} title="More" aria-busy={compact?.busy || undefined} {...STAY_LIVE} {...buttonProps}>{ICON_MORE}</button>
      {menu && <ContextMenu point={menu} anchorRef={anchor} ariaLabel={name} testId="org-thread-menu" returnFocus={button()} highlightFirst={menu.keys} onClose={close} items={items} />}
      {picker.node}
    </span>
  );
}
