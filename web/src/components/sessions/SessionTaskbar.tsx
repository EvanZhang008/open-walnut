/**
 * SessionTaskbar — Home's bar of open sessions that are not on the strip (2026-11-06,
 * the user: "like a taskbar in computer"; design A, a bar along the bottom of Home).
 *
 * A chip per session the user minimized, in the order it joined (drag to reorder). Its dot
 * wears its task's status in the colors every task pill wears (2026-11-09, the user: "red
 * means it is ready, green is working ... grey might means it is wait"): red for Needs you
 * (To read too) or a prompt waiting on the user, green while it works (pulsing while a turn
 * runs), blue when done, grey only while it waits or is snoozed. A click opens it back
 * onto the strip; × closes it to the background (the session keeps running). Hover,
 * or the ^ button, opens the small card: its status line, its last reply and a
 * one-line composer, the way a watch shows a phone's conversation.
 *
 * At the bar's right end, past a divider, Recent: the last few sessions that left the
 * strip without a Minimize (a close, a column pushed out), as lighter pills (2026-11-07,
 * design A). A click opens one back onto the strip; its × only takes it off the list; its "−" key,
 * or a drag onto the chips, keeps it minimized (2026-12-17, the user: "have a button for the renct
 * to move to minimized bar, and can also drag them"). Only
 * the newest RECENT_SHOWN are pills; the rest are rows of one "N more" menu after them, in
 * the same order with the same open and × (2026-11-09). Two switches in Settings > General
 * (2026-11-10): with only Recent the bar is not drawn (default), and a session leaving the strip
 * can become a chip instead of a Recent pill, as before (pages/sessionTaskbar.ts taskbarView).
 *
 * The rules of what is a chip live in pages/sessionTaskbar.ts; this file only draws.
 */
import '@/styles/header-fit.css';
import '@/styles/session-taskbar.css';
import { EmptyState, LoadingState } from '@/components/common/EmptyState';
import { useCallback, useEffect, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import type { Task } from '@open-walnut/core';
import { needsLineText } from '@open-walnut/user-status';
import { useSessionStatus } from '@/hooks/useSessionStatus';
import { useSessionSend } from '@/hooks/useSessionSend';
import { useMenuPlacement, menuPlacementStyle } from '@/hooks/useMenuPlacement';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { RECENT_SHOWN, chipStateOf, landsInEmptyBar, taskbarView, type ChipState, type TaskbarSettings } from '@/pages/sessionTaskbar';
import { fetchSessionHistory } from '@/api/sessions';
import { taskOfSession, taskStatusLabel } from '@/utils/session-status';
import { ICON_CLOSE, ICON_MINIMIZE } from '@/components/common/Icons';
import { MenuCaret } from '@/components/controls';
import { AnswerBox } from '@/components/common/AnswerBox';
import { AgentText } from '@/components/common/AgentText';
import { taskTextSource } from '@/utils/agent-text-source';
import { useImageAttachments, type ImageAttachments } from '@/components/common/image-attachments';
import { log } from '@/utils/log';
import { OPEN_CENTER_EVENT, OPEN_FILE_EVENT } from '@/utils/open-anywhere';

export interface SessionTaskbarProps {
  chips: readonly string[];
  /** Sessions that left the strip without a Minimize, newest first. */
  recent: readonly string[];
  tasks: readonly Task[];
  onRestore: (sessionId: string) => void;
  onClose: (sessionId: string) => void;
  onCloseRecent: (sessionId: string) => void;
  onMove: (sessionId: string, toIndex: number) => void;
  /** A Recent session kept on the chips: its key, or dropped on the chips (at a chip's place, or
   *  past the last one when dropped on the bar). */
  onKeepRecent: (sessionId: string, toIndex?: number) => void;
  /** Settings > General's taskbar switches (hooks/useTaskbarSettings.ts). */
  settings: TaskbarSettings;
}


/** The hover delay before a card opens, and the grace before it closes when the pointer leaves. */
const PEEK_OPEN_MS = 350;
const PEEK_CLOSE_MS = 250;

export function SessionTaskbar({ chips, recent, tasks, onRestore, onClose, onCloseRecent, onMove, onKeepRecent, settings }: SessionTaskbarProps) {
  // What is being dragged: a chip (reordered among the chips) or a Recent session (kept on the chips where it drops).
  const [dragged, setDragged] = useState<{ id: string; from: 'chip' | 'recent' } | null>(null);
  // Where a Recent drag would land: before the chip at this index, or chips.length for the end.
  const [landing, setLanding] = useState<number | null>(null);
  // What the bar draws is taskbarView's: no bar with only Recent while that switch is on.
  const view = taskbarView({ chips, recent }, settings);
  if (!view.shown) return null;
  const draggedOf = (e: DragEvent) => {
    if (dragged) return dragged;
    const chip = e.dataTransfer.getData(CHIP_DRAG);
    if (chip) return { id: chip, from: 'chip' as const };
    const fromRecent = e.dataTransfer.getData(RECENT_DRAG);
    return fromRecent ? { id: fromRecent, from: 'recent' as const } : null;
  };
  const dropAt = (e: DragEvent, index: number) => {
    e.preventDefault();
    e.stopPropagation();
    const d = draggedOf(e);
    if (d?.from === 'chip') onMove(d.id, index);
    // A Recent session lands where the line showed (the bar reads it from the pointer).
    else if (d) onKeepRecent(d.id, landing ?? index);
    setDragged(null);
    setLanding(null);
  };
  /** Where on the bar a Recent drag is: null off the chips' side (over Recent, or over the
   *  portalled "N more" menu, whose React events still bubble here); else the chip index it would
   *  land before, read from the pointer, so the gap between two chips lands between them. */
  const landingOf = (e: DragEvent): number | null => {
    const nav = e.currentTarget as HTMLElement;
    const target = e.target as Element;
    if (!nav.contains(target) || target.closest?.('.session-taskbar-recent')) return null;
    const rects = Array.from(nav.querySelectorAll<HTMLElement>(':scope > .session-taskbar-chip')).map((el) => el.getBoundingClientRect());
    const at = rects.findIndex((r) => e.clientX < r.left + r.width / 2);
    return at < 0 ? rects.length : at;
  };
  const onBarDragOver = (e: DragEvent) => {
    if (dragged?.from !== 'recent') return;
    const at = landingOf(e);
    if (at !== landing) setLanding(at);
    if (at == null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  };
  // Out of the bar: no landing shows (a release there does nothing). By the pointer, not
  // relatedTarget, which a drag event leaves null between the bar's own children in Chromium.
  const onBarDragLeave = (e: DragEvent) => {
    if (dragged?.from !== 'recent') return;
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    if (e.clientX < r.left || e.clientX >= r.right || e.clientY < r.top || e.clientY >= r.bottom) setLanding(null);
  };
  const onBarDrop = (e: DragEvent) => {
    const d = draggedOf(e);
    const at = d?.from === 'recent' ? landingOf(e) : null;
    if (!d || at == null) return;
    e.preventDefault();
    onKeepRecent(d.id, at);
    setDragged(null);
    setLanding(null);
  };
  const recentDrag = (sid: string) => ({
    onDragStart: (e: DragEvent) => { e.dataTransfer.setData(RECENT_DRAG, sid); e.dataTransfer.effectAllowed = 'move'; setDragged({ id: sid, from: 'recent' }); },
    onDragEnd: () => { setDragged(null); setLanding(null); },
  });
  return (
    <nav
      className="session-taskbar"
      aria-label="Open sessions"
      data-testid="session-taskbar"
      data-landing={dragged?.from === 'recent' && landing != null ? landing : undefined}
      // dragenter too: a drop target that does not take dragenter may get no dragover at all
      // (the HTML drag model makes the body the current target), so no landing would show.
      onDragEnter={onBarDragOver}
      onDragOver={onBarDragOver}
      onDragLeave={onBarDragLeave}
      onDrop={onBarDrop}
    >
      {chips.map((sid, i) => (
        <TaskbarChip
          key={sid}
          sessionId={sid}
          task={taskOfSession(tasks, sid)}
          dragging={dragged?.id === sid}
          landingBefore={dragged?.from === 'recent' && landing === i}
          landingAfter={dragged?.from === 'recent' && landing === chips.length && i === chips.length - 1}
          onRestore={onRestore}
          onClose={onClose}
          onDragStart={(e) => { e.dataTransfer.setData(CHIP_DRAG, sid); e.dataTransfer.effectAllowed = 'move'; setDragged({ id: sid, from: 'chip' }); }}
          onDragEnd={() => setDragged(null)}
          onDrop={(e) => dropAt(e, i)}
        />
      ))}
      {/* With no chip yet, where a dragged Recent session lands: a chip-sized slot. Past the last
          chip it is a line after it instead (no layout shift in a bar scrolled to its end). */}
      {dragged?.from === 'recent' && landsInEmptyBar(landing, chips) && <span className="session-taskbar-landing" aria-hidden="true" data-testid="session-taskbar-landing" />}
      {view.recent && (
        <div className="session-taskbar-recent" role="group" aria-label="Recently open" data-testid="session-taskbar-recent">
          <span className="session-taskbar-recent-label" aria-hidden="true">Recent</span>
          {recent.slice(0, RECENT_SHOWN).map((sid) => (
            <RecentPill key={sid} sessionId={sid} task={taskOfSession(tasks, sid)} dragging={dragged?.id === sid} onRestore={onRestore} onClose={onCloseRecent} onKeep={onKeepRecent} {...recentDrag(sid)} />
          ))}
          {recent.length > RECENT_SHOWN && (
            <RecentMore ids={recent.slice(RECENT_SHOWN)} tasks={tasks} onRestore={onRestore} onClose={onCloseRecent} onKeep={onKeepRecent} drag={recentDrag} dragActive={dragged !== null} />
          )}
        </div>
      )}
    </nav>
  );
}

interface ChipProps {
  sessionId: string;
  task: Task | undefined;
  dragging: boolean;
  /** A Recent session dragged over this chip lands here, before it: the chip shows the line. */
  landingBefore: boolean;
  /** …or after it, past the last chip. */
  landingAfter: boolean;
  onRestore: (sessionId: string) => void;
  onClose: (sessionId: string) => void;
  onDragStart: (e: DragEvent) => void;
  onDragEnd: () => void;
  onDrop: (e: DragEvent) => void;
}

/** The dot's state: chipStateOf (pages/sessionTaskbar.ts), the task's one user status. */
function useChipState(sessionId: string, task: Task | undefined) {
  const status = useSessionStatus(sessionId);
  const { state, running } = chipStateOf(task, status);
  return { status, state, running };
}

/** The drag types of the bar: a chip moved among the chips, a Recent session taken onto them. */
const CHIP_DRAG = 'text/x-walnut-chip';
const RECENT_DRAG = 'text/x-walnut-recent';

interface RecentDrag { onDragStart: (e: DragEvent) => void; onDragEnd: () => void }
type RecentProps = { sessionId: string; task: Task | undefined; onRestore: (id: string) => void; onClose: (id: string) => void; onKeep: (id: string) => void };

/** A Recent session's key that keeps it on the chips, as a Minimize would (2026-12-17). */
function KeepKey({ sessionId, title, onKeep, role }: { sessionId: string; title: string; onKeep: (id: string) => void; role?: 'menuitem' }) {
  return (
    <button type="button" role={role} className="session-taskbar-keep" onClick={() => onKeep(sessionId)}
      title="Move to the minimized bar" aria-label={`Move ${title} to the minimized bar`} data-testid="session-taskbar-keep">
      {ICON_MINIMIZE}
    </button>
  );
}

/** A Recent session's ×: it drops the session from the list (a pill and a More row draw the same key). */
function RecentCloseKey({ sessionId, title, onClose, role }: { sessionId: string; title: string; onClose: (id: string) => void; role?: 'menuitem' }) {
  return (
    <button type="button" role={role} className="session-taskbar-close" onClick={() => onClose(sessionId)} aria-label={`Remove ${title} from Recent`}>
      {ICON_CLOSE}
    </button>
  );
}

/** A Recent pill: the dot and title open it back onto the strip; its key (or a drag onto the chips)
 *  keeps it minimized; × drops it from the list. */
function RecentPill({ sessionId, task, dragging, onRestore, onClose, onKeep, onDragStart, onDragEnd }: RecentProps & RecentDrag & { dragging: boolean }) {
  const { state, running } = useChipState(sessionId, task);
  const title = task?.title || 'Session';
  return (
    <div className={`session-taskbar-recent-pill${dragging ? ' is-dragging' : ''}`} data-session-id={sessionId} data-state={state} data-running={running || undefined}
      draggable onDragStart={onDragStart} onDragEnd={onDragEnd}>
      <button type="button" className="session-taskbar-open" title={title} onClick={() => onRestore(sessionId)} aria-label={`Open ${title} (recent)`}>
        <span className="session-taskbar-dot" aria-hidden="true" />
        <span className="session-taskbar-title">{title}</span>
      </button>
      <KeepKey sessionId={sessionId} title={title} onKeep={onKeep} />
      <RecentCloseKey sessionId={sessionId} title={title} onClose={onClose} />
    </div>
  );
}

/** "N more": the older Recent sessions, one row each, opened by a click and placed by the menu rules. */
function RecentMore({ ids, tasks, onRestore, onClose, onKeep, drag, dragActive }: { ids: readonly string[]; tasks: readonly Task[]; onRestore: (id: string) => void; onClose: (id: string) => void; onKeep: (id: string) => void; drag: (id: string) => RecentDrag; dragActive: boolean }) {
  const [open, setOpen] = useState(false);
  // A row dragged out of the menu: the menu closes once that drag is over, dropped or not (the
  // row is gone from the page by its dragend when it dropped on the chips, so the bar's state says).
  const rowDragged = useRef(false);
  useEffect(() => {
    if (dragActive || !rowDragged.current) return;
    rowDragged.current = false;
    setOpen(false);
  }, [dragActive]);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const placement = useMenuPlacement(open, btnRef, menuRef, { align: 'right', preferSide: 'up', minHeight: 120, onAnchorLost: () => setOpen(false) });
  useOverlayLayer({
    open,
    refs: [menuRef, btnRef],
    onClose: (reason) => { setOpen(false); if (reason === 'escape') btnRef.current?.focus({ preventScroll: true }); },
  });
  const items = () => Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
  // A short window cuts the menu to fit: the row given the focus is scrolled into its view.
  const focusRow = (el: HTMLElement | null | undefined) => {
    if (!el) return;
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: 'nearest' });
  };
  // Opened, the first row takes the focus; the arrows move between the rows (and their x).
  // Once placed: an unplaced menu is not shown yet, and the focus would not take.
  const placed = !!placement;
  useEffect(() => {
    if (!open || !placed) return;
    const t = requestAnimationFrame(() => focusRow(items()[0]));
    return () => cancelAnimationFrame(t);
  }, [open, placed]);
  const onMenuKey = (e: ReactKeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const list = items();
    if (list.length === 0) return;
    const at = list.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1
      : e.key === 'ArrowDown' ? (at + 1) % list.length : (at - 1 + list.length) % list.length;
    focusRow(list[next]);
  };
  // x on a row: the focus goes to the row that takes its place; the last row gone takes the menu
  // and its button with it, so then to the last Recent pill.
  const remove = (sid: string, leave: (id: string) => void = onClose) => {
    const at = ids.indexOf(sid);
    const group = btnRef.current?.closest('.session-taskbar-recent') ?? null;
    leave(sid);
    requestAnimationFrame(() => {
      const rows = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('.session-taskbar-more-row .session-taskbar-open') ?? []);
      const pills = Array.from(group?.querySelectorAll<HTMLElement>('.session-taskbar-recent-pill .session-taskbar-open') ?? []);
      focusRow(rows[Math.min(at, rows.length - 1)] ?? (btnRef.current?.isConnected ? btnRef.current : pills[pills.length - 1]));
    });
  };
  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={`session-taskbar-more${open ? ' is-open' : ''}`}
        data-testid="session-taskbar-recent-more"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${ids.length} more recent`}
        onClick={() => setOpen(!open)}
      >{ids.length} more<MenuCaret /></button>
      {open && createPortal(
        <div
          ref={menuRef}
          className="session-taskbar-more-menu wn-overlay wn-menu"
          role="menu"
          aria-label="More recent sessions"
          data-testid="session-taskbar-recent-more-menu"
          style={menuPlacementStyle(placement)}
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={onMenuKey}
        >
          {ids.map((sid) => (
            <RecentMoreRow
              key={sid}
              sessionId={sid}
              task={taskOfSession(tasks, sid)}
              onRestore={(id) => { setOpen(false); onRestore(id); }}
              onClose={remove}
              onKeep={(id) => remove(id, onKeep)}
              onDragStart={(e) => { rowDragged.current = true; drag(sid).onDragStart(e); }}
              onDragEnd={drag(sid).onDragEnd}
            />
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}

function RecentMoreRow({ sessionId, task, onRestore, onClose, onKeep, onDragStart, onDragEnd }: RecentProps & RecentDrag) {
  const { state, running } = useChipState(sessionId, task);
  const title = task?.title || 'Session';
  return (
    <div className="session-taskbar-more-row" role="none" data-session-id={sessionId} data-state={state} data-running={running || undefined}
      draggable onDragStart={onDragStart} onDragEnd={onDragEnd}>
      <button type="button" role="menuitem" className="session-taskbar-open" title={title} onClick={() => onRestore(sessionId)} aria-label={`Open ${title} (recent)`}>
        <span className="session-taskbar-dot" aria-hidden="true" />
        <span className="session-taskbar-title">{title}</span>
      </button>
      <KeepKey sessionId={sessionId} title={title} onKeep={onKeep} role="menuitem" />
      <RecentCloseKey sessionId={sessionId} title={title} onClose={onClose} role="menuitem" />
    </div>
  );
}

function TaskbarChip({ sessionId, task, dragging, landingBefore, landingAfter, onRestore, onClose, onDragStart, onDragEnd, onDrop }: ChipProps) {
  const { status, state, running } = useChipState(sessionId, task);
  const title = task?.title || 'Session';
  const chipRef = useRef<HTMLDivElement>(null);
  // A card the pointer opened closes when the pointer leaves; one opened with ^ stays
  // until ^ again, Escape or a click outside.
  const [peek, setPeek] = useState<'none' | 'hover' | 'pinned'>('none');
  const [draft, setDraft] = useState('');
  const [sent, setSent] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle');
  const pictures = useImageAttachments();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearTimer = () => { if (timer.current) { clearTimeout(timer.current); timer.current = null; } };
  const hoverOpen = () => { clearTimer(); timer.current = setTimeout(() => setPeek((p) => (p === 'none' ? 'hover' : p)), PEEK_OPEN_MS); };
  const hoverClose = () => { clearTimer(); timer.current = setTimeout(() => setPeek((p) => (p === 'hover' ? 'none' : p)), PEEK_CLOSE_MS); };
  useEffect(() => clearTimer, []);
  useEffect(() => {
    if (peek === 'none') return;
    const onViewerOpen = () => { clearTimer(); setPeek('none'); };
    window.addEventListener(OPEN_FILE_EVENT, onViewerOpen);
    window.addEventListener(OPEN_CENTER_EVENT, onViewerOpen);
    return () => {
      window.removeEventListener(OPEN_FILE_EVENT, onViewerOpen);
      window.removeEventListener(OPEN_CENTER_EVENT, onViewerOpen);
    };
  }, [peek]);

  return (
    <div
      ref={chipRef}
      className={`session-taskbar-chip${dragging ? ' is-dragging' : ''}${landingBefore ? ' is-landing-before' : ''}${landingAfter ? ' is-landing-after' : ''}`}
      data-session-id={sessionId}
      data-state={state}
      data-running={running || undefined}
      draggable
      // The peek card is portalled but still this chip's child in React: a link dragged in it
      // (its reply's paths and URLs) must not start a chip move.
      onDragStart={(e) => { if (chipRef.current?.contains(e.target as Node)) onDragStart(e); }}
      onDragEnd={onDragEnd}
      onDragEnter={(e) => e.preventDefault()}
      onDragOver={(e) => e.preventDefault()}
      onDrop={onDrop}
      onPointerEnter={(e) => { if (e.pointerType === 'mouse') hoverOpen(); }}
      onPointerLeave={(e) => { if (e.pointerType === 'mouse') hoverClose(); }}
    >
      <button
        type="button"
        className="session-taskbar-open"
        onClick={() => { clearTimer(); setPeek('none'); onRestore(sessionId); }}
        aria-label={`Open ${title} (${task ? taskStatusLabel(task) : state})`}
      >
        <span className="session-taskbar-dot" aria-hidden="true" />
        <span className="session-taskbar-title">{title}</span>
      </button>
      <button
        type="button"
        className="session-taskbar-peek"
        onClick={() => { clearTimer(); setPeek((p) => (p === 'pinned' ? 'none' : 'pinned')); }}
        aria-label={`Peek at ${title}`}
        aria-haspopup="dialog"
        aria-expanded={peek !== 'none'}
      >
        <MenuCaret />
      </button>
      <button
        type="button"
        className="session-taskbar-close"
        onClick={() => { clearTimer(); setPeek('none'); onClose(sessionId); }}
        aria-label={`Close ${title} to the background`}
      >
        {ICON_CLOSE}
      </button>
      {peek !== 'none' && (
        <PeekCard
          sessionId={sessionId}
          task={task}
          title={title}
          state={state}
          running={running}
          anchorRef={chipRef}
          processStatus={status?.process_status ?? null}
          draft={draft}
          setDraft={setDraft}
          sent={sent}
          setSent={setSent}
          pictures={pictures}
          onOpen={() => { setPeek('none'); onRestore(sessionId); }}
          onDismiss={() => setPeek('none')}
          onLinkPress={() => { clearTimer(); setPeek('pinned'); }}
          onPointerEnter={clearTimer}
          onPointerLeave={hoverClose}
        />
      )}
    </div>
  );
}

interface PeekCardProps {
  sessionId: string;
  task: Task | undefined;
  title: string;
  state: ChipState;
  running: boolean;
  anchorRef: React.RefObject<HTMLDivElement | null>;
  processStatus: string | null;
  draft: string;
  setDraft: (text: string) => void;
  sent: 'idle' | 'sending' | 'sent' | 'failed';
  setSent: (state: 'idle' | 'sending' | 'sent' | 'failed') => void;
  pictures: ImageAttachments;
  onOpen: () => void;
  onDismiss: () => void;
  onLinkPress: () => void;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
}

/** The watch-size card: what the session needs or where it stands, its last reply, a composer. */
function PeekCard({ sessionId, task, title, state, running, anchorRef, processStatus, draft, setDraft, sent, setSent, pictures, onOpen, onDismiss, onLinkPress, onPointerEnter, onPointerLeave }: PeekCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const placement = useMenuPlacement(true, anchorRef, cardRef, { align: 'start', preferSide: 'up', minHeight: 160, onAnchorLost: onDismiss });
  const lastReply = useLastReply(sessionId, processStatus);
  const { send } = useSessionSend(sessionId, { sendOnly: true });
  const needsText = task?.user_status ? needsLineText(task.user_status) : '';
  const line = needsText || task?.user_status?.now || '';
  // The status line is the task's stored words: their recorded writer, never this card's session.
  const lineSource = taskTextSource(task, needsText ? 'needs' : 'report');

  // Escape and a press outside the card and its chip dismiss it (the one overlay layer, ahead of
  // the page's own Escape handlers). The press's click goes through: a press on another chip
  // opens that one. A peek card never takes Tab from the page.
  useOverlayLayer({ open: true, refs: [cardRef, anchorRef], onClose: onDismiss, passOutsideClick: true, trapFocus: false });
  const phone = usePhoneLayout();

  const submit = useCallback(async (raw: string) => {
    const text = raw.trim();
    const images = pictures.images;
    if ((!text && images.length === 0) || sent === 'sending') return;
    setSent('sending');
    const ok = await send(sessionId, text, images.length ? images : undefined);
    log.info('taskbar', 'card message sent', { sessionId, ok, images: images.length });
    if (ok) { setDraft(''); pictures.clear(); }
    setSent(ok ? 'sent' : 'failed');
  }, [send, sent, sessionId, pictures, setDraft, setSent]);

  return createPortal(
    <div
      ref={cardRef}
      className={`session-taskbar-card wn-overlay${phone ? ' is-phone-layer' : ''}`}
      data-state={state}
      data-running={running || undefined}
      data-testid="session-taskbar-card"
      style={menuPlacementStyle(placement)}
      onPointerDown={(e) => e.stopPropagation()}
      onClickCapture={(e) => { if ((e.target as Element).closest('a')) onLinkPress(); }}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      <div className="session-taskbar-card-head" data-fit-header="">
        <span className="session-taskbar-dot" aria-hidden="true" />
        <span className="session-taskbar-card-title wn-title" data-fit-title="">{title}</span>
        <button type="button" className="btn btn-sm btn-dense" onClick={onOpen}>Open</button>
      </div>
      {/* The status line and the last reply are the agent's words, source as written: a path, link,
          task or letter in them opens; the card's CSS keeps the reply to a few lines. */}
      {line && <div className="session-taskbar-card-line" data-testid="session-taskbar-card-line"><AgentText compact inline {...lineSource} text={line} /></div>}
      <div className="session-taskbar-card-reply" data-testid="session-taskbar-card-reply">
        {lastReply === null ? <LoadingState size="row" title="Loading the last reply…" />
          : lastReply ? <AgentText compact inline sessionId={sessionId} text={lastReply} /> : <EmptyState size="row" title="No reply yet" />}
      </div>
      <AnswerBox
        className="session-taskbar-card-composer"
        testId="session-taskbar-card-input"
        sendTestId="session-taskbar-card-send"
        draftKey={`taskbar-card:${sessionId}`}
        value={draft}
        placeholder="Reply…"
        maxRows={3}
        sendLabel="Send"
        sending={sent === 'sending'}
        ariaLabel={`Message ${title}`}
        pictures={pictures}
        onChange={(text) => { setDraft(text); if (sent !== 'sending') setSent('idle'); }}
        onSubmit={(text) => { void submit(text); }}
      />
      {sent === 'sent' && <div className="session-taskbar-card-muted" role="status">Sent.</div>}
      {sent === 'failed' && <div className="session-taskbar-card-error" role="status">Not sent. Open the session to retry.</div>}
    </div>,
    document.body,
  );
}

/** The newest assistant text of a session; null until the first read lands. Read again when its
 *  run state changes (a turn starts or ends), keeping the last text on screen meanwhile. */
function useLastReply(sessionId: string, processStatus: string | null): string | null {
  const [reply, setReply] = useState<string | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    fetchSessionHistory(sessionId, { tail: 12, signal: ac.signal })
      .then((res) => {
        const last = [...res.messages].reverse().find((m) => m.role === 'assistant' && m.text.trim());
        // The source as written: stripping Markdown first rewrote paths (underscores, asterisks).
        setReply(last ? last.text.trim() : '');
      })
      .catch((err: unknown) => {
        if (ac.signal.aborted) return;
        log.warn('taskbar', 'last reply read failed', { sessionId, error: String(err) });
        setReply('');
      });
    return () => ac.abort();
  }, [sessionId, processStatus]);
  return reply;
}
