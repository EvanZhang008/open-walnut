/**
 * CalendarContextMenu — right-click menu for the calendar surfaces, replacing
 * the browser menu with regular calendar actions:
 *   task chip   → Open task · Complete · Unschedule (clear that date) · Delete
 *   event chip  → Hide event · Hide its calendar · Delete event (writable calendars only)
 *   empty slot  → New task… · New event… (seeds the quick-create popover)
 * With the experiment plugin_backend_on_host on, the shared right-click menu (common/ContextMenu.tsx):
 * its rows and icons, focus look, unavailable rows and the one reason under them, its placement at the
 * pointer and its dismissal; while the calendar's machine is away the rows that need it rest.
 * Off, the menu of before, unchanged (CalendarContextMenuClassic.tsx), until the experiment ends.
 */
import { useState } from 'react';
import { ContextMenu, type ContextMenuItem } from '@/components/common/ContextMenu';
import type { CalendarItem } from './calendar-items';
import { calendarEventNeedsApproval } from '@/api/calendar';
import './visibility.css';
import type { CreateSeed } from './QuickCreatePopover';
import { openTaskHere } from '@/utils/open-session';
import { useNavigate } from 'react-router-dom';
import { useExperimental } from '@/hooks/useExperimental';
import * as ICONS from '@/components/common/Icons';
import { useCalendarAway } from './calendar-away';
import { CalendarContextMenuClassic } from './CalendarContextMenuClassic';

export interface CalendarContextTarget {
  point: { x: number; y: number };
  /** Right-clicked chip (absent for empty-space clicks). */
  item?: CalendarItem;
  /** Empty-space click: the slot seed (absent for chip clicks). */
  seed?: CreateSeed;
  /** The element the menu was opened on (the chip or the slot under the cursor): only a scroll that moves it closes the menu. */
  origin?: HTMLElement | null;
}

export interface CalendarContextMenuProps {
  target: CalendarContextTarget;
  onClose: () => void;
  /** Clear the date the chip stands for (task-start → start_date, task-due → due_date). */
  onUnscheduleTask?: (item: CalendarItem) => void;
  /** Mark the task COMPLETE (human action — the calendar is a human surface). */
  onCompleteTask?: (item: CalendarItem) => void;
  /** Delete the task entirely (two-step confirm, same as event delete). */
  onDeleteTask?: (item: CalendarItem) => void;
  onDeleteEvent?: (item: CalendarItem) => void;
  /** Hide this one event in Walnut (read-only calendars too); the source keeps it. */
  onHideEvent?: (eventId: string) => void;
  /** Hide the external calendar that owns the selected event. */
  onHideCalendar?: (calendarId: string) => void;
  /** Open the quick-create popover on the given tab. */
  onCreate?: (seed: CreateSeed, tab: 'task' | 'event') => void;
  /** Event creation is possible (writable source connected). */
  canCreateEvent?: boolean;
}

export function CalendarContextMenu(props: CalendarContextMenuProps) {
  return useExperimental('plugin_backend_on_host') ? <SharedCalendarContextMenu {...props} /> : <CalendarContextMenuClassic {...props} />;
}

function SharedCalendarContextMenu({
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
  // Deleting an event writes through to the REAL external calendar with no
  // undo, so a single stray right-click+click must not be enough.
  const [confirmDelete, setConfirmDelete] = useState(false);
  // The calendar's machine is away (calendar-away.tsx): every row that writes the calendar rests
  // (the shared menu's unavailable row, its one reason under them); the task rows stay, they are
  // Walnut's, and so do the hide rows: hiding is Walnut's own setting, never the source's.
  const away = useCalendarAway();
  const rest = away ? { disabled: true, title: away.needs } : {};

  const { item, seed } = target;
  const items: ContextMenuItem[] = [];
  if (item && item.kind !== 'event') {
    items.push(
      { key: 'open-task', label: 'Open task', icon: ICONS.ICON_OPEN_APP, onSelect: () => openTaskHere(item.task.id, navigate) },
      { key: 'complete-task', label: 'Complete task', icon: ICONS.ICON_CHECK, onSelect: () => onCompleteTask?.(item), when: !!onCompleteTask },
      { key: 'unschedule', label: item.kind === 'task-due' ? 'Clear due date' : 'Unschedule', icon: ICONS.ICON_CALENDAR, onSelect: () => onUnscheduleTask?.(item), when: !!onUnscheduleTask },
      {
        key: 'delete-task', danger: true, icon: ICONS.ICON_TRASH, when: !!onDeleteTask, keepOpen: !confirmDelete,
        label: confirmDelete ? 'Delete — are you sure?' : 'Delete task',
        onSelect: confirmDelete ? () => onDeleteTask?.(item) : () => setConfirmDelete(true),
      },
    );
  }
  if (item?.kind === 'event') {
    const ev = item.event;
    const writable = !ev.readonly;
    items.push({ key: 'calendar', info: true, title: ev.calendarName, label: `${ev.calendarName} · ${ev.accountName}${ev.readonly ? ' (read-only)' : ''}` });
    if (ev.readonly && ev.readonlyReason) items.push({ key: 'readonly', info: true, label: ev.readonlyReason });
    items.push(
      { key: 'hide-event', label: 'Hide event', icon: ICONS.ICON_EYE_OFF, onSelect: () => onHideEvent?.(ev.id), when: !!onHideEvent },
      { key: 'hide-calendar', label: 'Hide calendar', icon: ICONS.ICON_EYE_OFF, onSelect: () => onHideCalendar?.(ev.calendarId), when: !!onHideCalendar },
    );
    // While Delete rests (its machine away) its warning goes, and what Hide does stays.
    if (writable && calendarEventNeedsApproval(ev)) {
      items.push(away
        ? { key: 'hide-note', info: true, label: 'Hide leaves the source unchanged.' }
        : { key: 'delete-warning', info: true, label: `${ev.recurring ? 'Recurring series. ' : ''}Delete may notify the organizer${ev.recurring ? ' and affect the whole series' : ''}. Hide leaves the source unchanged.` });
    }
    items.push({
      key: 'delete-event', danger: true, icon: ICONS.ICON_TRASH, when: writable && !!onDeleteEvent, keepOpen: !confirmDelete,
      label: confirmDelete ? 'Delete — are you sure?' : 'Delete event',
      onSelect: confirmDelete ? () => onDeleteEvent?.(item) : () => setConfirmDelete(true),
      ...rest,
    });
  }
  if (seed && onCreate) {
    items.push(
      { key: 'new-task', label: 'New task…', icon: ICONS.ICON_PLUS, onSelect: () => onCreate(seed, 'task') },
      { key: 'new-event', label: 'New event…', icon: ICONS.ICON_CALENDAR, onSelect: () => onCreate(seed, 'event'), when: !!canCreateEvent, ...rest },
    );
  }

  return <ContextMenu point={target.point} items={items} onClose={onClose} returnFocus={target.origin} testId="cal-ctx-menu" ariaLabel="Calendar" />;
}
