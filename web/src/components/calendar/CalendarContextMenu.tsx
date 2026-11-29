/**
 * CalendarContextMenu — right-click menu for the calendar surfaces, replacing
 * the browser menu with regular calendar actions:
 *   task chip   → Open task · Complete · Unschedule (clear that date) · Delete
 *   event chip  → Hide event · Hide its calendar · Delete event (writable calendars only)
 *   empty slot  → New task… · New event… (seeds the quick-create popover)
 * The shared right-click menu (common/ContextMenu.tsx): its rows, focus look, unavailable rows and
 * the reason under them, its placement at the pointer and its dismissal.
 */
import { useState } from 'react';
import { ContextMenu, type ContextMenuItem } from '@/components/common/ContextMenu';
import type { CalendarItem } from './calendar-items';
import { calendarEventNeedsApproval } from '@/api/calendar';
import './visibility.css';
import type { CreateSeed } from './QuickCreatePopover';
import { openTaskHere } from '@/utils/open-session';
import { useNavigate } from 'react-router-dom';
import { useCalendarAway } from './calendar-away';

export interface CalendarContextTarget {
  point: { x: number; y: number };
  /** Right-clicked chip (absent for empty-space clicks). */
  item?: CalendarItem;
  /** Empty-space click: the slot seed (absent for chip clicks). */
  seed?: CreateSeed;
}

interface Props {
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

export function CalendarContextMenu({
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
}: Props) {
  const navigate = useNavigate();
  // Deleting an event writes through to the REAL external calendar with no
  // undo, so a single stray right-click+click must not be enough.
  const [confirmDelete, setConfirmDelete] = useState(false);
  // The calendar's machine is away (calendar-away.tsx): every row that writes the calendar rests
  // (the shared menu's unavailable row, its reason under it); the task rows stay, they are Walnut's.
  const away = useCalendarAway();
  const rest = away ? { disabled: true, title: away.needs } : {};

  const { item, seed } = target;
  const items: ContextMenuItem[] = [];
  if (item && item.kind !== 'event') {
    items.push(
      { key: 'open-task', label: 'Open task', onSelect: () => openTaskHere(item.task.id, navigate) },
      { key: 'complete-task', label: 'Complete task', onSelect: () => onCompleteTask?.(item), when: !!onCompleteTask },
      { key: 'unschedule', label: item.kind === 'task-due' ? 'Clear due date' : 'Unschedule', onSelect: () => onUnscheduleTask?.(item), when: !!onUnscheduleTask },
      {
        key: 'delete-task', danger: true, when: !!onDeleteTask, keepOpen: !confirmDelete,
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
      // Hiding is the calendar plugin's own write too: it rests with the rest while its machine is away.
      { key: 'hide-event', label: 'Hide event', onSelect: () => onHideEvent?.(ev.id), when: !!onHideEvent, ...rest },
      { key: 'hide-calendar', label: 'Hide calendar', onSelect: () => onHideCalendar?.(ev.calendarId), when: !!onHideCalendar, ...rest },
    );
    if (writable && calendarEventNeedsApproval(ev) && !away) {
      items.push({ key: 'delete-warning', info: true, label: `${ev.recurring ? 'Recurring series. ' : ''}Delete may notify the organizer${ev.recurring ? ' and affect the whole series' : ''}. Hide leaves the source unchanged.` });
    }
    items.push({
      key: 'delete-event', danger: true, when: writable && !!onDeleteEvent, keepOpen: !confirmDelete,
      label: confirmDelete ? 'Delete — are you sure?' : 'Delete event',
      onSelect: confirmDelete ? () => onDeleteEvent?.(item) : () => setConfirmDelete(true),
      ...rest,
    });
  }
  if (seed && onCreate) {
    items.push(
      { key: 'new-task', label: 'New task…', onSelect: () => onCreate(seed, 'task') },
      { key: 'new-event', label: 'New event…', onSelect: () => onCreate(seed, 'event'), when: !!canCreateEvent, ...rest },
    );
  }

  return <ContextMenu point={target.point} items={items} onClose={onClose} testId="cal-ctx-menu" ariaLabel="Calendar" />;
}
