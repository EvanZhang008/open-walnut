/**
 * CalendarsPopover — the in-view calendar visibility switcher (toolbar
 * "Calendars" button). Same data + PUT as Settings → Calendar, scoped to the
 * one thing you tweak while looking at the grid: which calendars show.
 * Footer links into the full Settings section for everything else.
 *
 * Visibility is written through the shared calendar store, not a private copy:
 * this popover used to keep its own optimistic list while the context menu's
 * "Hide calendar" patched the grid, so the same action felt instant one way and
 * laggy the other.
 */
import { useId, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { useMenuPlacement, menuPlacementStyle } from '@/hooks/useMenuPlacement';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { useCalendarVisibility } from '@/hooks/useCalendarEvents';
import type { CalendarEvent, CalendarInfo } from '@/api/calendar';
import { EmptyState, LoadingState, UnavailableState } from '@/components/common/EmptyState';
import { dayDate, lineStart, pointInTime } from '@/utils/time';
import './visibility.css';
import { hidingRests, useCalendarAway } from './calendar-away';

interface Props {
  anchorEl: HTMLElement;
  onClose: () => void;
  /** Individually hidden events in the surface's range. */
  hiddenEvents?: CalendarEvent[];
  onShowEvent?: (eventId: string) => void;
}

function formatWhen(ev: CalendarEvent): string {
  const at = new Date(ev.start.includes('T') ? ev.start : `${ev.start}T00:00:00`);
  if (Number.isNaN(at.getTime())) return ev.start;
  return ev.allDay ? dayDate(at) : pointInTime(at);
}

/** Its own portalled flyout, so a long list scrolls instead of growing the parent. */
function HiddenEventsFlyout({ anchorRef, events, onShow, onClose }: {
  anchorRef: RefObject<HTMLElement | null>;
  events: CalendarEvent[];
  onShow: (eventId: string) => void;
  onClose: () => void;
}) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const placement = useMenuPlacement(true, anchorRef, listRef, { minHeight: 120, onAnchorLost: onClose });
  return createPortal(
    <div
      ref={listRef}
      className="cal-cals-popover cal-hidden-events wn-overlay wn-glass"
      style={{ ...menuPlacementStyle(placement) }}
      role="dialog"
      aria-label="Hidden events"
      data-testid="cal-hidden-events"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="cal-cals-account">Hidden events</div>
      {events.length === 0 && <EmptyState size="row" role="presentation" title="No hidden events here" />}
      {events.map((ev) => (
        <div key={ev.id} className="cal-hidden-events-row">
          <span className="cal-settings-dot" style={{ background: ev.color ?? 'var(--accent)' }} />
          <span className="cal-hidden-events-text">
            <span className="cal-cals-name" title={ev.title}>{ev.title || '(No title)'}</span>
            <span className="cal-hidden-events-when">{lineStart(formatWhen(ev))}</span>
          </span>
          <button type="button" className="cal-hidden-events-show" onClick={() => onShow(ev.id)}>
            Show
          </button>
        </div>
      ))}
    </div>,
    document.body,
  );
}

export function CalendarsPopover({ anchorEl, onClose, hiddenEvents = [], onShowEvent }: Props) {
  const anchorRef = useRef<HTMLElement | null>(anchorEl);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const hiddenBtnRef = useRef<HTMLButtonElement | null>(null);
  const [hiddenOpen, setHiddenOpen] = useState(false);
  // Showing or hiding a calendar is Walnut's own setting: it rests only when nothing runs the plugin.
  const away = useCalendarAway();
  const rests = hidingRests(away);
  const awayId = useId();
  const placement = useMenuPlacement(true, anchorRef, menuRef);
  const { calendars, unavailable, setHidden } = useCalendarVisibility();

  // Escape wherever focus is (the shared layer); an outside press is the backdrop's.
  useOverlayLayer({ passOutsideClick: true, open: true, refs: [menuRef], closeOnOutside: false, trapFocus: false, onClose: (reason) => { if (reason === 'escape') onClose(); } });

  const byAccount = new Map<string, CalendarInfo[]>();
  for (const c of calendars ?? []) {
    const list = byAccount.get(c.account);
    if (list) list.push(c);
    else byAccount.set(c.account, [c]);
  }

  return createPortal(
    <>
      <div className="cal-popover-backdrop" onClick={onClose} />
      <div
        className="cal-cals-popover wn-overlay wn-menu wn-glass"
        ref={menuRef}
        style={menuPlacementStyle(placement)}
        data-testid="cal-cals-popover"
        role="menu"
        aria-label="Visible calendars"
        onPointerDown={(event) => event.stopPropagation()}
      >
        {calendars === null && !unavailable && <LoadingState size="row" role="presentation" title="Loading calendars…" />}
        {unavailable && (
          <UnavailableState
            size="row" role="presentation"
            title="External calendars are off or unavailable"
            hint={<>Check <Link to="/settings#calendar" onClick={onClose}>Settings → Calendar Accounts</Link>.</>}
          />
        )}
        {rests && <span id={awayId} hidden>{away!.needs}</span>}
        {[...byAccount.entries()].map(([account, list]) => (
          <div key={account} className="cal-cals-group">
            <div className="cal-cals-account">{account}</div>
            {list.map((c) => (
              <button
                key={c.id}
                type="button"
                className="cal-cals-row"
                title={c.readonly ? `${c.title} (read-only)` : c.title}
                role="menuitemcheckbox"
                aria-checked={!c.hidden}
                aria-disabled={rests ? true : undefined}
                aria-describedby={rests ? awayId : undefined}
                data-hover-tip={rests ? away!.needs : undefined}
                data-hover-tip-side="right"
                onClick={() => { if (!rests) setHidden(c.id, !c.hidden); }}
              >
                <span className="cal-cals-check" aria-hidden="true" />
                <span className="cal-settings-dot" style={{ background: c.color }} />
                <span className="cal-cals-name">{c.title}</span>
              </button>
            ))}
          </div>
        ))}
        {onShowEvent && (hiddenEvents.length > 0 || hiddenOpen) && (
          <div className="cal-cals-group">
            <button
              ref={hiddenBtnRef}
              type="button"
              aria-haspopup="dialog"
              className="cal-cals-row cal-hidden-events-btn"
              aria-expanded={hiddenOpen}
              aria-label={`Hidden events (${hiddenEvents.length})`}
              onClick={() => setHiddenOpen((open) => !open)}
            >
              <span className="cal-cals-name">Hidden events</span>
              <span className="cal-hidden-events-count">{hiddenEvents.length}</span>
            </button>
          </div>
        )}
        {onShowEvent && hiddenOpen && (
          <HiddenEventsFlyout
            anchorRef={hiddenBtnRef}
            events={hiddenEvents}
            onShow={onShowEvent}
            onClose={() => setHiddenOpen(false)}
          />
        )}
        <div className="cal-cals-footer">
          <Link to="/settings#calendar" onClick={onClose}>
            Calendar settings…
          </Link>
        </div>
      </div>
    </>,
    document.body
  );
}
