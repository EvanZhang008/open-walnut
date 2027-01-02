/**
 * KebabGroup: one collapsed row of the session ⋮ menu that opens its rows in place.
 * Rows are grouped by the object they act on: Dates, Move & team, Views, Copy & open,
 * Debug, Details. A flat menu is too long to scan; each group keeps its rows one click
 * away, the way the Status and Start / Due rows open.
 *
 * Every group's content is a short, fixed list (no async rows), so it expands inline;
 * the menu's own placement scrolls it when the window is short.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { DisclosureChevron } from '@/components/controls';
import '@/styles/session-kebab-groups.css';

/** A self-opening group the user closed (localStorage, per group test id). */
const CLOSED_KEY = 'open-walnut-kebab-group-closed:';

export function KebabGroup({ label, hint, icon, badge, testId, openWhen, children }: {
  label: string;
  /** What the group holds, shown on the closed row ("code · web · notes"). */
  hint?: string;
  icon: ReactNode;
  /** A count that must be seen without opening the group (work still running). */
  badge?: ReactNode;
  testId?: string;
  /** Opens by itself while this holds (the Open group while the session serves a web page),
   *  unless the user closed it that way: that choice is kept (per group, in this browser). */
  openWhen?: boolean;
  children: ReactNode;
}) {
  const keptClosed = () => { try { return !!testId && localStorage.getItem(`${CLOSED_KEY}${testId}`) === '1'; } catch { return false; } };
  const [open, setOpen] = useState(() => !!openWhen && !keptClosed());
  const touched = useRef(false);
  /** When it opened by itself, for a press already on its way: that press meant to open it. */
  const openedItself = useRef(-Infinity);
  useEffect(() => {
    if (!openWhen || touched.current || open || keptClosed()) return;
    openedItself.current = performance.now();
    setOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-decided when openWhen turns true only
  }, [openWhen]);
  const bodyRef = useRef<HTMLDivElement>(null);
  // In a menu short enough to scroll, a group near the foot opens below the fold:
  // bring its rows into view so the click visibly did something.
  useEffect(() => {
    if (open) bodyRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [open]);
  return (
    <div className={`task-kebab-group${open ? ' open' : ''}`} data-testid={testId}>
      <button
        type="button"
        data-choice-exempt="menu row that opens its group of rows, drawn like the menu rows around it"
        className="task-kebab-item task-kebab-group-toggle"
        aria-expanded={open}
        aria-label={label}
        onClick={(e) => {
          e.stopPropagation();
          touched.current = true;
          const next = !open || performance.now() - openedItself.current < 400;
          setOpen(next);
          // Closed while it would open by itself: remembered; opened again: forgotten.
          if (openWhen !== undefined && testId) {
            try { if (next) localStorage.removeItem(`${CLOSED_KEY}${testId}`); else if (openWhen) localStorage.setItem(`${CLOSED_KEY}${testId}`, '1'); } catch { /* storage off */ }
          }
        }}
      >
        <span className="task-kebab-icon">{icon}</span>
        {/* The hint shows only on the closed row; the open rows say it themselves. */}
        <span className={`task-kebab-group-label${!open && hint ? ' with-hint' : ''}`}>{label}</span>
        {!open && hint && <span className="task-kebab-group-hint" aria-hidden="true">{hint}</span>}
        {/* Open, the row inside carries the same count. */}
        {!open && badge}
        {/* The one chevron of every menu row that opens more (standard.md, Big menus): the Status,
            Snooze and Team rows draw the same. */}
        <DisclosureChevron open={open} />
      </button>
      {open && <div ref={bodyRef} className="task-kebab-group-body" role="group" aria-label={label}>{children}</div>}
    </div>
  );
}
