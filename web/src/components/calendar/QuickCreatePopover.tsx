/**
 * QuickCreatePopover — clicking or drag-selecting empty calendar space opens
 * this creator, laid out like a desktop calendar's new-event popover:
 *  - a placeholder block appears in the grid at once, at the slot being
 *    created, and follows the form (title, times, calendar colour);
 *  - the popover opens BESIDE that block with an arrow pointing at it, never
 *    over it (useMenuPlacement `beside`);
 *  - an Event | Task switch on top. Event is the default; the last one the user
 *    picked is kept (usePageView), so it survives a reload and an app restart.
 * The Event side is EventCreateForm; the Task side is QuickTaskComposer with the
 * slot's dates pre-seeded. Event shows only while a writable calendar exists.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Task } from '@open-walnut/core';
import { useMenuPlacement, menuPlacementStyle } from '@/hooks/useMenuPlacement';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import type { PlacementArrow } from '@/hooks/menu-placement-beside';
import { useTasksContext } from '@/contexts/TasksContext';
import { useProjectRegistry } from '@/hooks/useProjectRegistry';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { QuickTaskComposer } from '@/components/tasks/QuickTaskComposer';
import type { CreateTaskInput } from '@/api/tasks';
import { usePageView } from '@/utils/view-memory';
import { useAppPageName } from '@/focus-spaces/useFocusApps';
import { SegmentedControl, type SegmentedOption } from '@/components/controls';
import { EventCreateForm, type CreateEventInput, type EventPreview } from './EventCreateForm';
import { CreatePlaceholderBlock } from './CalendarGridGhosts';
import { isInboxProject } from '@open-walnut/core';
import { useCalendarAway } from './calendar-away';

export type CreateKind = 'event' | 'task';
export { ONE_LINE_BELOW_PX } from './CalendarGridGhosts';
export const isCreateKind = (v: unknown): v is CreateKind => v === 'event' || v === 'task';
const KIND_OPTIONS: ReadonlyArray<SegmentedOption<CreateKind>> = [{ value: 'event', label: 'Event' }, { value: 'task', label: 'Task' }];

/** Where the grid draws the block being created while the popover is open. */
export interface CreatePlaceholder {
  /** A time-grid day column (timed) or an all-day cell (a chip in its list). */
  host: HTMLElement;
  /** Timed hosts: minute from the column's day start → px from its top. */
  minuteToPx?: (min: number) => number;
  /** The host's day: a column runs past midnight, so tomorrow's 1 AM sits at its minute 1500. */
  day?: string;
}

export interface CreateSeed {
  /** Slot's date ("YYYY-MM-DD") or datetime ("…T09:00:00"). */
  start: string;
  /** Present when the user drag-selected a range. */
  end?: string;
  /** Element to anchor the popover to (small anchors: month cells). */
  anchorEl?: HTMLElement;
  /**
   * Pointer coords to anchor to instead, when there is no placeholder (a
   * context-menu "New…" outside the time grid). Never a day column: it is a
   * day tall, and the popover would land at its bottom.
   */
  anchorPoint?: { x: number; y: number };
  /** Draw a placeholder block here and anchor the popover beside it. */
  placeholder?: CreatePlaceholder;
  /** Open on this side (the context menu's "New event…" / "New task…"); it becomes the kept choice. */
  tab?: CreateKind;
}

interface Props {
  seed: CreateSeed;
  onClose: () => void;
  onCreateTask: (input: CreateTaskInput) => Promise<Task>;
  /** Present when the calendar source is writable — enables the Event side. */
  onCreateEvent?: (input: CreateEventInput) => Promise<unknown>;
}

export function QuickCreatePopover({ seed, onClose, onCreateTask, onCreateEvent }: Props) {
  const { tasks } = useTasksContext();
  const projectRegistry = useProjectRegistry();
  // Event by default; the last side the user picked after that (2026-11-16, the
  // user: "default event instead of task", and remember the one chosen).
  const [kind, setKind] = usePageView<CreateKind>(useAppPageName('calendar'), 'createKind', 'event', isCreateKind);
  // A context menu's "New event…" / "New task…" opens on that side and makes it
  // the kept choice; a click on the switch then wins as usual.
  const [openedAs, setOpenedAs] = useState(seed.tab);
  useEffect(() => {
    if (seed.tab) setKind(seed.tab);
  }, [seed.tab, setKind]);
  const pick = (k: CreateKind) => {
    setOpenedAs(undefined);
    setKind(k);
  };
  // The page's canCreateEvent gate is OPTIMISTIC while calendar sources load; if
  // it settles to "no writable source", the Task side shows (the kept choice stays).
  // The calendar's machine is away (calendar-away.tsx): Event rests and says why, Task works.
  // With its machine away and nothing read, no calendar can be written, yet the Event side still
  // shows, resting with its reason (the design, 2): never a popover that hides that events exist.
  const away = useCalendarAway();
  const awayId = useId();
  const shown: CreateKind = onCreateEvent && !away ? (openedAs ?? kind) : 'task';
  const kindOptions = useMemo<ReadonlyArray<SegmentedOption<CreateKind>>>(() => (away
    ? KIND_OPTIONS.map((o) => (o.value === 'event' ? { ...o, disabled: true, describedBy: awayId, data: { 'data-hover-tip': away.needs, 'data-hover-tip-side': 'below' } } : o))
    : KIND_OPTIONS), [away, awayId]);

  const blockRef = useRef<HTMLDivElement | null>(null);
  const anchorRef = useRef<HTMLElement | null>(seed.anchorEl ?? null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  // Portalled to the body, outside the app shell: on a phone its keys take a finger as the shell's do.
  const phone = usePhoneLayout();
  const anchorPoint = useMemo(
    () => (seed.placeholder || seed.anchorEl || !seed.anchorPoint ? null : seed.anchorPoint),
    [seed.placeholder, seed.anchorEl, seed.anchorPoint],
  );
  // The placeholder is committed with the popover (a portal in the same render),
  // so the hook's layout pass already finds it.
  const [preview, setPreview] = useState<EventPreview | null>(null);
  // No calendar can take an event: open on Task this time (the kept choice stays).
  const onNoCalendar = useLeanCallback(() => setOpenedAs((cur) => cur ?? 'task'), []);
  const placement = useMenuPlacement(true, seed.placeholder ? blockRef : anchorRef, menuRef, {
    anchorPoint,
    beside: !anchorPoint,
    gap: anchorPoint ? 2 : 12,
    align: 'left',
    onAnchorLost: onClose,
    // The block moves with the form's day and start time: follow it.
    anchorKey: preview ? `${preview.day}|${preview.allDay}|${preview.startMin}` : undefined,
  });

  const onPreview = useLeanCallback((p: EventPreview) => setPreview(p), []);

  // Escape closes the popover wherever focus is (a field, its chrome, <body>): the shared layer takes
  // it first, so a flyout opened from the form (its own layer, on top) closes alone. An outside press
  // is the backdrop's (double-click guard below), never the layer's.
  useOverlayLayer({ passOutsideClick: true, open: true, refs: [menuRef], closeOnOutside: false, trapFocus: false, onClose: (reason) => { if (reason === 'escape') onClose(); } });

  // Flat list of existing project names for the composer's datalist. Registry
  // first (an existing-but-EMPTY project must not be badged "new"), then names
  // seen on tasks while that fetch is in flight. Deduped case-insensitively.
  const projectOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const name of projectRegistry.projectNames) {
      if (name.trim()) seen.set(name.trim().toLowerCase(), name.trim());
    }
    for (const task of tasks) {
      // The Inbox is no name to pick here: leaving the project empty files there.
      if (task.title.startsWith('.metadata') || !task.project || isInboxProject(task.project)) continue;
      const key = task.project.toLowerCase();
      if (!seen.has(key)) seen.set(key, task.project);
    }
    return [...seen.values()].sort((a, b) => a.localeCompare(b));
  }, [tasks, projectRegistry.projectNames]);

  // A drag-selected range is the task's working block (start→end), NOT a deadline.
  const initialDates = useMemo(() => ({ start: seed.start, end: seed.end }), [seed.start, seed.end]);

  return createPortal(
    <>
      {/* Instinctive double-clicks must not toggle-close: the popover the 1st
          click opened puts this backdrop under the 2nd click. detail>1 = later
          clicks of a multi-click: swallow them. mousedown too: QuickTaskComposer
          closes itself on any document mousedown outside. */}
      <div
        className="cal-popover-backdrop"
        onMouseDown={(e) => {
          if (e.detail > 1) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
        onClick={(e) => {
          if (e.detail <= 1) onClose();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
      />
      {seed.placeholder && (
        <CreatePlaceholderBlock
          blockRef={blockRef}
          placeholder={seed.placeholder}
          seed={seed}
          kind={shown}
          preview={shown === 'event' ? preview : null}
        />
      )}
      <div
        className={`cal-create-popover wn-overlay wn-glass${phone ? ' is-phone-layer' : ''}`}
        ref={menuRef}
        style={menuPlacementStyle(placement)}
        data-kind={shown}
        onPointerDown={(e) => e.stopPropagation()}
        // QuickTaskComposer closes on any document mousedown outside itself; the
        // popover's own padding, gaps and scrollbar are not outside.
        onMouseDown={(e) => e.stopPropagation()}
      >
        {away && <span id={awayId} hidden>{away.needs}</span>}
        {(onCreateEvent || away) && (
          <SegmentedControl size="sm"
            className="cal-create-tabs"
            aria-label="New item kind"
            fill
            value={shown}
            onChange={pick}
            // The side shown can be a one-off (a context menu's, or Task with no calendar): a click
            // on it makes it the kept choice.
            reselect
            options={kindOptions}
          />
        )}
        {/* The event form stays mounted while Task shows (and while its machine is away), so a
            switch there and back keeps the times, the calendar and all-day the user set. */}
        {onCreateEvent && (
          <div className="cal-create-side" hidden={shown !== 'event'}>
            <EventCreateForm seed={seed} onClose={onClose} onCreateEvent={onCreateEvent} onPreview={onPreview} onNoCalendar={onNoCalendar} active={shown === 'event'} />
          </div>
        )}
        {shown === 'task' && (
          <QuickTaskComposer
            open
            onClose={onClose}
            projectOptions={projectOptions}
            initialDates={initialDates}
            onCreate={async (input) => {
              // pinnedTier needs the Focus Bar plumbing MainPage owns: out of scope here.
              await onCreateTask({
                title: input.title,
                priority: input.priority,
                project: input.project,
                due_date: input.due_date,
                start_date: input.start_date,
                end_date: input.end_date,
                ...(input.local ? { source: 'local' } : {}),
              });
              onClose();
            }}
          />
        )}
      </div>
      {/* After the popover, at its z-index: over its border, under a flyout opened from it. */}
      <PopoverArrow arrow={placement?.arrow} />
    </>,
    document.body
  );
}

/** The arrow on the popover's edge, pointing at the block (a sibling: the popover clips its own overflow). */
function PopoverArrow({ arrow }: { arrow?: PlacementArrow }) {
  if (!arrow) return null;
  return (
    <div
      className="cal-create-arrow wn-glass-fill"
      data-edge={arrow.edge}
      style={{ position: 'fixed', left: arrow.x, top: arrow.y, zIndex: 'var(--z-menu)' }}
      aria-hidden="true"
    />
  );
}
