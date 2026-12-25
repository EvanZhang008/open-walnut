/**
 * The calendar's right-click menu as it is with the experiment plugin_backend_on_host off: kept as
 * it was until the experiment ends (then CalendarContextMenu.tsx's shared-menu one replaces it).
 *   task chip   → Open task · Complete · Unschedule (clear that date) · Delete
 *   event chip  → Hide event · Hide its calendar · Delete event (writable calendars only)
 *   empty slot  → New task… · New event… (seeds the quick-create popover)
 * Anchored at the pointer via useMenuPlacement's anchorPoint mode.
 */
import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useMenuPlacement, menuPlacementStyle } from '@/hooks/useMenuPlacement';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import type { CalendarContextMenuProps } from './CalendarContextMenu';
import { calendarEventNeedsApproval } from '@/api/calendar';
import './visibility.css';
import { openTaskHere } from '@/utils/open-session';
import { useNavigate } from 'react-router-dom';

export function CalendarContextMenuClassic({
  target,
  onClose,
  onUnscheduleTask,
  onCompleteTask,
  onDeleteTask,
  onDeleteEvent,
  onHideEvent,
  onHideCalendar,
  onCreate,
  canCreateEvent,
}: CalendarContextMenuProps) {
  const navigate = useNavigate();
  const anchorRef = useRef<HTMLElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const placement = useMenuPlacement(true, anchorRef, menuRef, { anchorPoint: target.point });
  // Deleting an event writes through to the REAL external calendar with no
  // undo, so a single stray right-click+click must not be enough.
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Escape through the shared layer; an outside press is the backdrop's.
  useOverlayLayer({ passOutsideClick: true, open: true, refs: [menuRef], closeOnOutside: false, trapFocus: false, onClose: (reason) => { if (reason === 'escape') onClose(); } });

  const { item, seed } = target;
  const isTask = item && item.kind !== 'event';
  const isEvent = item?.kind === 'event';
  const eventWritable = isEvent && !item.event.readonly;

  const run = (fn: () => void) => () => {
    fn();
    onClose();
  };

  return createPortal(
    <>
      <div className="cal-popover-backdrop" onClick={onClose} onContextMenu={(e) => { e.preventDefault(); onClose(); }} />
      <div
        className="cal-ctx-menu wn-overlay wn-menu wn-glass"
        ref={menuRef}
        style={menuPlacementStyle(placement)}
        role="menu"
        data-testid="cal-ctx-menu"
        onPointerDown={(event) => event.stopPropagation()}
      >
        {isTask && (
          <>
            <button role="menuitem" className="wn-menu-row" onClick={run(() => openTaskHere(item.task.id, navigate))}>
              Open task
            </button>
            {onCompleteTask && (
              <button role="menuitem" className="wn-menu-row" onClick={run(() => onCompleteTask(item))}>
                Complete task
              </button>
            )}
            {onUnscheduleTask && (
              <button role="menuitem" className="wn-menu-row" onClick={run(() => onUnscheduleTask(item))}>
                {item.kind === 'task-due' ? 'Clear due date' : 'Unschedule'}
              </button>
            )}
            {onDeleteTask && (
              <button
                role="menuitem"
                className="wn-menu-row danger"
                onClick={confirmDelete ? run(() => onDeleteTask(item)) : () => setConfirmDelete(true)}
              >
                {confirmDelete ? 'Delete — are you sure?' : 'Delete task'}
              </button>
            )}
          </>
        )}
        {isEvent && (
          <>
            <div className="cal-ctx-label" title={item.event.calendarName}>
              {item.event.calendarName} · {item.event.accountName}
              {item.event.readonly ? ' (read-only)' : ''}
            </div>
            {item.event.readonly && item.event.readonlyReason && <div className="cal-item-warning">{item.event.readonlyReason}</div>}
            {onHideEvent && (
              <button role="menuitem" className="wn-menu-row" onClick={run(() => onHideEvent(item.event.id))}>
                Hide event
              </button>
            )}
            {onHideCalendar && (
              <button role="menuitem" className="wn-menu-row" onClick={run(() => onHideCalendar(item.event.calendarId))}>
                Hide calendar
              </button>
            )}
            {eventWritable && calendarEventNeedsApproval(item.event) && (
              <div className="cal-item-warning">{item.event.recurring ? 'Recurring series. ' : ''}Delete may notify the organizer{item.event.recurring ? ' and affect the whole series' : ''}. Hide leaves the source unchanged.</div>
            )}
            {eventWritable && onDeleteEvent && (
              <button
                role="menuitem"
                className="wn-menu-row danger"
                onClick={confirmDelete ? run(() => onDeleteEvent(item)) : () => setConfirmDelete(true)}
              >
                {confirmDelete ? 'Delete — are you sure?' : 'Delete event'}
              </button>
            )}
          </>
        )}
        {seed && onCreate && (
          <>
            <button role="menuitem" className="wn-menu-row" onClick={run(() => onCreate(seed, 'task'))}>
              New task…
            </button>
            {canCreateEvent && (
              <button role="menuitem" className="wn-menu-row" onClick={run(() => onCreate(seed, 'event'))}>
                New event…
              </button>
            )}
          </>
        )}
      </div>
    </>,
    document.body
  );
}
