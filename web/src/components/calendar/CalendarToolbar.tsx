import { memo, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { addDays, formatDateOnly } from '@/utils/calendar-date';
import { calendarTitle } from '@/utils/calendar-grid-labels';
import { CalendarGridControls } from './CalendarGridControls';
import { SegmentedControl, type SegmentedOption } from '@/components/controls';
import { ICON_CHEVRON_LEFT, ICON_CHEVRON_RIGHT } from '@/components/common/Icons';
import '@/styles/header-fit.css';

export type CalendarViewKind = 'day' | 'week' | 'month';

/** The view switch: one of three modes of the same grid (a segmented control, not tabs). */
const VIEW_OPTIONS: ReadonlyArray<SegmentedOption<CalendarViewKind>> = (['day', 'week', 'month'] as const)
  .map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1), className: 'cal-view-btn' }));

interface Props {
  view: CalendarViewKind;
  anchor: Date;
  onViewChange: (view: CalendarViewKind) => void;
  onAnchorChange: (day: string) => void;
  /** Rail visibility toggle (week/day views' unscheduled-task list). */
  railOpen: boolean;
  onToggleRail: () => void;
  /** Opens the in-view calendar visibility popover, anchored to the button. */
  onOpenCalendars?: (anchorEl: HTMLElement) => void;
  /**
   * A status that rides the toolbar (the calendar's machine away, calendar-away.tsx): after the
   * date while the whole line fits, else on a line of its own under the toolbar, whole, its start
   * under the first key. The date and the keys never move for it, and the toolbar never wraps.
   */
  status?: ReactNode;
  /** Changes when the status's words change (it is measured again). */
  statusKey?: string;
}

/** Toolbar gaps (globals.css .cal-toolbar, .cal-toolbar-left): the room the status needs beside its neighbours. */
const LEFT_GAP = 10;
const BAR_GAP = 12;

/**
 * Whether the status fits on the toolbar's line: the left group's own parts (the date at its whole
 * width), the status, and the right group, with their gaps, inside the toolbar's room.
 */
function useStatusInline(barRef: RefObject<HTMLDivElement | null>, leftRef: RefObject<HTMLDivElement | null>, rightRef: RefObject<HTMLDivElement | null>, statusRef: RefObject<HTMLSpanElement | null>, on: boolean, key: string | undefined): boolean {
  const [inline, setInline] = useState(true);
  const decideRef = useRef<() => void>(() => {});
  // Every render may change what the bar holds (the title's dates, the view keys): measure again.
  useLayoutEffect(() => { decideRef.current(); });
  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!on || !bar) return;
    const decide = () => {
      const left = leftRef.current;
      const right = rightRef.current;
      const status = statusRef.current;
      if (!left || !right || !status) return;
      const parts = [...left.children].filter((c) => !c.classList.contains('cal-toolbar-status-slot')) as HTMLElement[];
      const own = parts.reduce((w, c) => w + (c.classList.contains('cal-title') ? c.scrollWidth : c.getBoundingClientRect().width), 0) + LEFT_GAP * Math.max(0, parts.length - 1);
      const style = getComputedStyle(bar);
      const room = bar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const need = own + LEFT_GAP + status.scrollWidth + BAR_GAP + right.getBoundingClientRect().width;
      setInline(need <= room);
    };
    decideRef.current = decide;
    decide();
    // The bar's width, and each part's: the title (its words change with the dates), the view keys,
    // the status; and any change of their words, which an ellipsised title shows in no box.
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(decide);
    const watched = [bar, rightRef.current, statusRef.current, ...(leftRef.current ? [...leftRef.current.children] : [])];
    for (const el of watched) if (el) ro?.observe(el);
    const mo = typeof MutationObserver === 'undefined' ? null : new MutationObserver(decide);
    for (const el of [leftRef.current, rightRef.current]) if (el) mo?.observe(el, { subtree: true, childList: true, characterData: true });
    return () => { ro?.disconnect(); mo?.disconnect(); decideRef.current = () => {}; };
  }, [barRef, leftRef, rightRef, statusRef, on, key]);
  return inline;
}

const STEP: Record<CalendarViewKind, number> = { day: 1, week: 7, month: 0 };

export const CalendarToolbar = memo(function CalendarToolbar({
  view,
  anchor,
  onViewChange,
  onAnchorChange,
  railOpen,
  onToggleRail,
  onOpenCalendars,
  status,
  statusKey,
}: Props) {
  const barRef = useRef<HTMLDivElement>(null);
  const leftRef = useRef<HTMLDivElement>(null);
  const rightRef = useRef<HTMLDivElement>(null);
  const statusRef = useRef<HTMLSpanElement>(null);
  const inline = useStatusInline(barRef, leftRef, rightRef, statusRef, !!status, statusKey);
  const step = (dir: 1 | -1) => {
    const next =
      view === 'month'
        ? new Date(anchor.getFullYear(), anchor.getMonth() + dir, 1)
        : addDays(anchor, STEP[view] * dir);
    onAnchorChange(formatDateOnly(next));
  };

  const statusEl = status ? <span ref={statusRef} className="cal-toolbar-status-slot">{status}</span> : null;
  return (
    <>
    <div ref={barRef} className="cal-toolbar" data-fit-header="">
      <div ref={leftRef} className="cal-toolbar-left">
        <button
          type="button"
          className={`btn btn-icon cal-rail-toggle${railOpen ? ' active' : ''}`}
          onClick={onToggleRail}
          title={railOpen ? 'Hide task list' : 'Show task list'}
          aria-label={railOpen ? 'Hide task list' : 'Show task list'}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <rect x="3" y="4" width="7" height="16" rx="1.5" />
            <line x1="14" y1="7" x2="21" y2="7" />
            <line x1="14" y1="12" x2="21" y2="12" />
            <line x1="14" y1="17" x2="21" y2="17" />
          </svg>
        </button>
        <button type="button" className="btn btn-sm cal-today-btn" onClick={() => onAnchorChange(formatDateOnly(new Date()))}>
          Today
        </button>
        <div className="cal-nav-btns">
          <button type="button" className="btn btn-icon" onClick={() => step(-1)} aria-label="Previous" title="Previous">
            {ICON_CHEVRON_LEFT}
          </button>
          <button type="button" className="btn btn-icon" onClick={() => step(1)} aria-label="Next" title="Next">
            {ICON_CHEVRON_RIGHT}
          </button>
        </div>
        <h2 className="pane-title cal-title" data-fit-title="">{calendarTitle(view, anchor)}</h2>
        {inline && statusEl}
      </div>
      <div ref={rightRef} className="cal-toolbar-right">
        {view !== 'month' && <CalendarGridControls />}
        {onOpenCalendars && (
          <button
            type="button"
            className="btn btn-sm cal-cals-btn"
            onClick={(e) => onOpenCalendars(e.currentTarget)}
            title="Choose which calendars to show"
            aria-label="Calendars"
            data-testid="cal-cals-btn"
          >
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="4" width="18" height="17" rx="2" />
              <line x1="3" y1="9" x2="21" y2="9" />
              <line x1="8" y1="2" x2="8" y2="6" />
              <line x1="16" y1="2" x2="16" y2="6" />
              <circle cx="8.5" cy="14" r="1.4" fill="currentColor" stroke="none" />
              <circle cx="12" cy="14" r="1.4" fill="currentColor" stroke="none" />
              <circle cx="15.5" cy="14" r="1.4" fill="currentColor" stroke="none" />
            </svg>
            <span className="cal-cals-label">Calendars</span>
          </button>
        )}
        <SegmentedControl
          className="cal-view-switch"
          aria-label="Calendar view"
          value={view}
          onChange={onViewChange}
          options={VIEW_OPTIONS}
        />
      </div>
    </div>
    {!inline && statusEl && <div className="cal-toolbar-status-line" data-testid="cal-toolbar-status-line">{statusEl}</div>}
    </>
  );
});
