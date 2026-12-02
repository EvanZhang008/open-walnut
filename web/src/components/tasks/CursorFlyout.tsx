/**
 * The picker a context-menu SETTING row opens.
 *
 * The context menu has already closed by the time a setting's picker shows (running a row closes
 * it), so there is no element left to hang the picker on. It anchors at the viewport point the
 * right-click landed on instead, and {@link useCursorFlyout} owns the state that outlives the menu:
 * the target the menu was opened for, the point, and the dismissals (Escape, a press outside, any
 * scroll, a resize). Both the folder menu's Project row and the project menu's Sort row use it, so
 * the two cannot drift.
 *
 * {@link OptionPickerFlyout} is the short-list picker (Sort). It wears the project flyout's classes
 * on purpose: the outside-press and scroll closers everywhere already exempt
 * `.task-kebab-project-flyout`, and one look across every picker a menu can open.
 */
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useMenuPlacement, menuPlacementStyle } from '@/hooks/useMenuPlacement';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { MicInput } from '@/components/common/BoxMic';
import { EmptyState } from '@/components/common/EmptyState';
import { rowAnchorOf, scrollMovedRow, type RowAnchor } from '@/utils/cursor-menu-scroll';

/** A viewport point; `bottom` when the anchor is a line (a button): `y` is its top and a flyout flipped up clears it. */
export interface CursorPoint { x: number; y: number; bottom?: number }

export interface CursorFlyoutHandle<T> {
  /** The open picker's target and anchor, or null. The point is stable while open (it is state). */
  state: { payload: T; point: CursorPoint; origin?: HTMLElement | null } | null;
  /** `origin`: the row the menu was opened on, when the host has it (ContextMenu's `returnFocus`).
   *  Then only a scroll that moves that row closes the picker, and Escape puts focus back on it. */
  open: (payload: T, point: CursorPoint, origin?: HTMLElement | null) => void;
  close: () => void;
  /** `useMenuPlacement` wants a trigger ref; a cursor anchor has none, so this stays empty by design. */
  noTrigger: RefObject<HTMLElement | null>;
}

const FLYOUT_SELECTOR = '.task-kebab-project-flyout';
const insideFlyout = (target: EventTarget | null) =>
  !!(target as HTMLElement | null)?.closest?.(FLYOUT_SELECTOR);

export function useCursorFlyout<T>(): CursorFlyoutHandle<T> {
  const [state, setState] = useState<{ payload: T; point: CursorPoint; origin?: HTMLElement | null } | null>(null);
  const noTrigger = useRef<HTMLElement | null>(null);
  const picking = state !== null;
  const origin = state?.origin ?? null;

  // Escape and a press outside go through the one overlay stack (useOverlayLayer). The picker
  // element belongs to the host, so "inside" is its class, not a ref.
  useOverlayLayer({
    passOutsideClick: true,
    open: picking,
    refs: [],
    exemptSelectors: [FLYOUT_SELECTOR],
    onClose: (reason) => {
      setState(null);
      if (reason === 'escape' && origin?.isConnected) origin.focus({ preventScroll: true });
    },
  });
  // The picker outlives the menu that opened it, so it owns its own dismissal. A scroll closes it:
  // a cursor anchor is a frozen viewport point. With the row it was opened on known, only a scroll
  // that moved that row does, the rule ContextMenu keeps (cursor-menu-scroll.ts; 2026-09-22: a pane
  // following its own tail took the menu down under a hand that never moved; 2026-11-04: scroll
  // anchoring after a live update above the row shifted its list's scrollTop and left the row in
  // place), and it arms a frame late, as there: the close of the menu re-renders the row and can
  // clamp its list's scrollTop.
  useEffect(() => {
    if (!picking) return;
    const close = () => setState(null);
    let row: RowAnchor | null = null;
    let armed = false;
    const arm = requestAnimationFrame(() => { armed = true; row = rowAnchorOf(origin); });
    const onScroll = (e: Event) => {
      if (!armed || insideFlyout(e.target)) return;
      if (scrollMovedRow(row, e.target)) close();
    };
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close);
    return () => {
      cancelAnimationFrame(arm);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', close);
    };
  }, [picking, origin]);

  return {
    state,
    open: (payload, point, from) => setState({ payload, point, ...(from ? { origin: from } : {}) }),
    close: () => setState(null),
    noTrigger,
  };
}

export interface FlyoutOption<V extends string> { value: V; label: string }

/** What one row of a capped list measures (a one-line option), for the height a `maxRows` list stops at. */
const OPTION_ROW_PX = 30;
/** The filter box and its margins above the rows. */
const FILTER_PX = 44;

/**
 * A pick-one list: the current option carries a check and holds the focus. A short list (Sort) is
 * only its rows. A long one passes `filterFrom` (a filter box above the rows once there are more than
 * that, as the project picker has) and `maxRows` (the height it stops at, then it scrolls inside
 * itself); a long title wraps in full.
 */
export function OptionPickerFlyout<V extends string>({ anchorPoint, anchorRef, options, current, ariaLabel, onPick, onClose, footer, maxRows, filterFrom }: {
  anchorPoint: CursorPoint;
  anchorRef: RefObject<HTMLElement | null>;
  options: ReadonlyArray<FlyoutOption<V>>;
  current: V | undefined;
  ariaLabel: string;
  onPick: (value: V) => void;
  onClose: () => void;
  /** More actions under the options (the board's Move menu: its snooze and done rows). */
  footer?: ReactNode;
  /** The most rows it shows at once; more scroll inside the list. */
  maxRows?: number;
  /** A filter box above the rows when there are more options than this. */
  filterFrom?: number;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState('');
  const filtering = filterFrom !== undefined && options.length > filterFrom;
  const q = filter.trim().toLowerCase();
  const shown = q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;
  const placement = useMenuPlacement(true, anchorRef, listRef, {
    minHeight: 120,
    anchorPoint,
    align: 'left',
    onAnchorLost: onClose,
    ...(maxRows ? { heightCap: maxRows * OPTION_ROW_PX + (filtering ? FILTER_PX : 0) + 8 } : {}),
  });
  // Keyboard reaches the list the way it reached the row: focus lands on the current option, the
  // arrows walk the rest. Without it the menu's close dropped focus on <body> and the picker it had
  // just opened was unreachable without a mouse. A filtered list opens on its filter box instead.
  useEffect(() => {
    const list = listRef.current;
    if (!list || filtering) return;
    (list.querySelector<HTMLElement>('[aria-selected="true"]') ?? list.querySelector<HTMLElement>('button'))
      ?.focus({ preventScroll: true });
  }, [placement !== null]);
  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    // The options and the footer's buttons, not the filter box's mic.
    const buttons = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[role="option"], .task-kebab-flyout-footer button') ?? []);
    const at = buttons.indexOf(document.activeElement as HTMLElement);
    // From the filter box (not a row): down goes to the first row, up to the last.
    const to = at < 0 ? (step > 0 ? 0 : buttons.length - 1) : (at + step + buttons.length) % buttons.length;
    buttons[to]?.focus({ preventScroll: true });
  };
  const pick = (option: FlyoutOption<V>) => {
    // Re-picking the current option is a dismiss, not a write.
    if (option.value !== current) onPick(option.value);
    onClose();
  };
  return createPortal(
    <div
      ref={listRef}
      className="task-kebab-project-flyout wn-overlay wn-menu"
      role="listbox"
      aria-label={ariaLabel}
      style={menuPlacementStyle(placement)}
      onKeyDown={onKeyDown}
      onClick={(e) => e.stopPropagation()}
      // Portal events bubble through the React tree into the sortable row's drag sensors.
      onPointerDown={(e) => e.stopPropagation()}
    >
      {filtering && (
        <MicInput fieldClassName="task-kebab-project-filter-field mic-field-compact" data-no-draft="search"
          className="task-kebab-project-filter is-sm"
          placeholder="Filter…"
          aria-label={`Filter: ${ariaLabel}`}
          value={filter}
          setText={setFilter}
          autoFocus
        />
      )}
      {shown.map((option) => (
        <button
          key={option.value}
          type="button"
          role="option"
          aria-selected={current === option.value}
          data-option={option.value}
          className={`task-kebab-project-opt${current === option.value ? ' active' : ''}`}
          onClick={(e) => { e.stopPropagation(); pick(option); }}
        >
          <span className="task-kebab-project-opt-name wn-title">{option.label}</span>
        </button>
      ))}
      {filtering && q && shown.length === 0 && <EmptyState size="row" title="Nothing matches" />}
      {footer && <div className="task-kebab-flyout-footer">{footer}</div>}
    </div>,
    document.body,
  );
}
