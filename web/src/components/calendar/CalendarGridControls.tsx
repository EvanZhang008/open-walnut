import { GRID_ZOOM_LEVELS, setCalendarGridSettings, useCalendarGridSettings } from './calendar-grid-settings';
import { ICON_MINUS, ICON_PLUS } from '@/components/common/Icons';
import './grid-controls.css';

/**
 * The time scale of a calendar grid: zoom out, the zoom (a press resets it), zoom in, and all 24
 * hours on or off. Every key is the family's (buttons.css): quiet icon keys round the zoom they
 * step, and "24h", an on/off key (aria-pressed): the plain key in a toolbar, where a text action
 * with no fill reads as bare words beside the filled keys. `dense`: the Agenda's header line,
 * where every key is quiet and 24 px tall.
 */
export function CalendarGridControls({ dense }: { dense?: boolean }) {
  const { zoom, fullDay } = useCalendarGridSettings();
  // The toggle is named, never the hour range it shows today ("7-1" read as a cryptic number,
  // N2-18 on the phone and the UI audit of 2026-11-21 on the Agenda side bar); its pressed state
  // says when all 24 hours show.
  const index = GRID_ZOOM_LEVELS.indexOf(zoom as typeof GRID_ZOOM_LEVELS[number]);
  return (
    <div className="cal-grid-controls" role="group" aria-label="Calendar time scale">
      <button type="button" className={dense ? 'btn btn-ghost btn-icon btn-sm' : 'btn btn-ghost btn-icon'} aria-label="Zoom out calendar" title="Zoom out" disabled={index === 0}
        onClick={() => setCalendarGridSettings({ zoom: GRID_ZOOM_LEVELS[index - 1] })}>{ICON_MINUS}</button>
      <button type="button" className={dense ? 'btn btn-ghost btn-sm btn-tight btn-dense cal-zoom-value' : 'btn btn-ghost btn-sm btn-tight cal-zoom-value'} aria-label="Reset calendar zoom" title="Reset zoom to 100%"
        onClick={() => setCalendarGridSettings({ zoom: 1 })}>{Math.round(zoom * 100)}%</button>
      <button type="button" className={dense ? 'btn btn-ghost btn-icon btn-sm' : 'btn btn-ghost btn-icon'} aria-label="Zoom in calendar" title="Zoom in" disabled={index === GRID_ZOOM_LEVELS.length - 1}
        onClick={() => setCalendarGridSettings({ zoom: GRID_ZOOM_LEVELS[index + 1] })}>{ICON_PLUS}</button>
      <button type="button" className={dense ? 'btn btn-ghost btn-sm btn-tight btn-dense cal-hours-toggle' : 'btn btn-sm btn-tight cal-hours-toggle'} aria-label={fullDay ? 'Show 7 AM to 1 AM' : 'Show full day'}
        title={fullDay ? 'Show 7 AM to 1 AM' : 'Show all 24 hours'} aria-pressed={fullDay}
        onClick={() => setCalendarGridSettings({ fullDay: !fullDay })}>24h</button>
    </div>
  );
}
