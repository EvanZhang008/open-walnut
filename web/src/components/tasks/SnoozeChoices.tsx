/**
 * Snooze choices the board offers in one tap (2026-11-07, the user: the board's Move menu "should also
 * show buttons of snoozed"): a few presets that run out at 9:00, and "Pick a date…", which opens the
 * calendar as its own flyout (a menu never grows in place: web/src/AGENTS.md, Menus & overlays). A
 * snooze is the task's start date, what the task menu's "Snooze until" writes (core/snooze.ts).
 */
import { useEffect, useRef, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useMenuPlacement, menuPlacementStyle } from '@/hooks/useMenuPlacement';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { DatePicker } from '@/components/common/DatePicker';
import { flyoutAnchoring, type CursorPoint } from './CursorFlyout';
import { snoozePresets, soonSnoozePresets, todayIso } from './quick-sort-model';
import '@/styles/quick-sort.css';

export function SnoozeRows({ onSnooze, onPickDate, onClear, soon }: {
  onSnooze: (date: string) => void;
  onPickDate: () => void;
  /** Shown when the task is snoozed now. */
  onClear?: () => void;
  /** Offer "In 1 hour" and "In 3 hours" first (one ask's "check again later"). */
  soon?: boolean;
}) {
  return (
    <div className="snooze-rows" role="group" aria-label="Snooze until">
      <div className="snooze-rows-head wn-menu-heading">Snooze until</div>
      {[...(soon ? soonSnoozePresets() : []), ...snoozePresets()].map(p => (
        <button key={p.id} type="button" className="task-kebab-project-opt snooze-row" data-snooze={p.id}
          onClick={e => { e.stopPropagation(); onSnooze(p.date); }}>
          <span className="task-kebab-project-opt-name wn-title">{p.label}</span>
          <span className="snooze-row-hint">{p.hint}</span>
        </button>
      ))}
      <button type="button" className="task-kebab-project-opt snooze-row" data-snooze="pick" onClick={e => { e.stopPropagation(); onPickDate(); }}>
        <span className="task-kebab-project-opt-name wn-title">Pick a date…</span>
      </button>
      {onClear && <button type="button" className="task-kebab-project-opt snooze-row" data-snooze="clear" onClick={e => { e.stopPropagation(); onClear(); }}>
        <span className="task-kebab-project-opt-name wn-title">Clear snooze</span>
      </button>}
    </div>
  );
}

/** A flyout placed at a viewport point, or against its button when it has no point (it follows the
 *  button as the page moves: useCursorFlyout's openFrom), wearing the project flyout's class so every outside-press
 *  and scroll closer already exempts it. Focus lands on its first button. It is an overlay layer of
 *  its own: Escape or a press outside closes it, focus going back to the anchor when it has one.
 *  A host's layer that opened in the same render sits above it and closes it first (useCursorFlyout
 *  puts focus back on the row); a flyout opened later from the host's (Pick a date) is the top. */
function PointFlyout({ anchorPoint, anchorRef, label, className, onClose, children }: {
  anchorPoint?: CursorPoint; anchorRef: RefObject<HTMLElement | null>; label: string; className?: string;
  onClose: () => void; children: ReactNode;
}) {
  // On a phone its keys take the finger's size (is-phone-layer, as every portalled layer with family keys).
  const phone = usePhoneLayout();
  const ref = useRef<HTMLDivElement>(null);
  const placement = useMenuPlacement(true, anchorRef, ref, { minHeight: 120, ...flyoutAnchoring(anchorPoint), onAnchorLost: onClose });
  useOverlayLayer({
    open: true,
    // The anchor counts as inside: a press on the trigger is the trigger's own toggle.
    refs: [ref, anchorRef],
    trapFocus: false,
    passOutsideClick: true,
    onClose: (reason) => { onClose(); if (reason === 'escape') anchorRef.current?.focus({ preventScroll: true }); },
  });
  useEffect(() => { ref.current?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true }); }, [placement !== null]);
  const onKeyDown = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const buttons = Array.from(ref.current?.querySelectorAll<HTMLElement>('.snooze-row') ?? []);
    const at = buttons.indexOf(document.activeElement as HTMLElement);
    buttons[(at + step + buttons.length) % buttons.length]?.focus({ preventScroll: true });
  };
  return createPortal(
    <div ref={ref} className={`task-kebab-project-flyout wn-overlay${phone ? ' is-phone-layer' : ''}${className ? ` ${className}` : ''}`} role="dialog" aria-label={label}
      style={menuPlacementStyle(placement)} onKeyDown={onKeyDown} onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}>
      {children}
    </div>,
    document.body,
  );
}

export function SnoozeFlyout({ anchorPoint, anchorRef, onSnooze, onPickDate, onClear, onClose, soon }: {
  anchorPoint?: CursorPoint; anchorRef: RefObject<HTMLElement | null>;
  onSnooze: (date: string) => void; onPickDate: () => void; onClear?: () => void; onClose: () => void;
  soon?: boolean;
}) {
  return <PointFlyout anchorPoint={anchorPoint} anchorRef={anchorRef} label="Snooze until" className="wn-menu" onClose={onClose}>
    <SnoozeRows soon={soon} onSnooze={d => { onSnooze(d); onClose(); }} onPickDate={onPickDate} onClear={onClear ? () => { onClear(); onClose(); } : undefined} />
  </PointFlyout>;
}

export function SnoozeDateFlyout({ anchorPoint, anchorRef, date, onPick, onClose }: {
  anchorPoint?: CursorPoint; anchorRef: RefObject<HTMLElement | null>; date?: string | null;
  onPick: (date: string | null) => void; onClose: () => void;
}) {
  return <PointFlyout anchorPoint={anchorPoint} anchorRef={anchorRef} label="Snooze until a date" className="snooze-date-flyout" onClose={onClose}>
    <div className="snooze-rows-head wn-menu-heading">Snooze until</div>
    <DatePicker inline withTime date={date} minDate={todayIso()} onChange={d => { onPick(d); onClose(); }} />
  </PointFlyout>;
}
