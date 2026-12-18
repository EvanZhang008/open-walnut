/**
 * Where a narrow session header's hidden tool-row items go: the tool row's own
 * menu, never the title row's kebab (2026-10-03: window buttons in the task kebab
 * read as task actions and confused).
 *
 * `SessionHeaderMoreMenu` is the "..." chip on the tool row and its menu: one row
 * per hidden view chip (Changed, Files, Board, Terminal, Fork, a plugin fact
 * the user pinned to the header), then, after a divider, one per hidden window button (Open in new tab,
 * Minimize). Watch and Locate are no header buttons any more: they are rows of the kebab, by name
 * (2026-11-09, the user: "this 2 put iot in the drop down").
 *
 * Its rows proxy to the REAL element, which stays mounted under `data-hidden="true"`
 * (see useSessionHeaderFit.ts): a click on a row is `.click()` on it, and a
 * row's state (the open view, pinned or not) is read from its live attributes.
 * There is no second copy of any handler or label to drift.
 */
import { useCallback, useEffect, useReducer, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { menuPlacementStyle, useMenuPlacement } from '@/hooks/useMenuPlacement';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { exceptMotionMarks } from '@/utils/hidden-motion';
import { ICON_FILE, ICON_FOLDER_OUTLINE, ICON_MINIMIZE, ICON_MORE, ICON_SEARCH, ICON_TERMINAL } from '../common/Icons';
import { MirroredIcon } from '../common/MirroredIcon';
import { TAG_ICON } from './SessionHeaderLabels';
import { APPS_ICON, BOARD_ICON, FORK_ICON, PLAN_ICON, THREADS_ICON } from './SessionMenuRow';
import { SLOT_ID_PREFIX, TOOL_ITEMS, toolItemSpec, useToolRowFit } from './useSessionHeaderFit';
import { HEADER_TOOL_CLASS, TASK_SLOT_SPACER } from './header-record-gate';

// A synchronous fit must not recreate the composer's observers during resize delivery.
// `sessionId` and `place` (the panel's place) key the fit kept for the next time this row is drawn (useToolRowFit).
export function SessionHeaderToolRow({ rowRef, sessionId, place, children }: {
  rowRef: RefObject<HTMLDivElement | null>;
  sessionId: string;
  place: string;
  children: (fit: { hid: (id: string) => 'true' | 'false'; inMore: string[] }) => ReactNode;
}) {
  const fit = useToolRowFit(rowRef, sessionId, place);
  return <div className="session-meta-row-2" ref={rowRef}>
    {children({ hid: (id) => fit.hidden.has(id) ? 'true' : 'false', inMore: fit.inMore })}
  </div>;
}

const itemOf = (row: HTMLElement | null, id: string) => row?.querySelector<HTMLElement>(`[data-header-id="${id}"]`) ?? null;

/** The row's name for an item: its own, or a pinned plugin fact's title. */
const nameOf = (row: HTMLElement | null, id: string) => toolItemSpec(id, itemOf(row, id))?.name ?? id;

/** Click the hidden item's own button (a wrapper's child, or the item itself). */
function activate(row: HTMLElement | null, id: string) {
  const el = itemOf(row, id);
  if (!el) return;
  const target = el.matches('button, [role="button"]') ? el : el.querySelector<HTMLElement>('button, [role="button"]') ?? el;
  target.click();
}

interface ItemState {
  /** The open view. */
  value: string;
  /** The real button's accessible name ("Find on Home" where the panel is not on Home). */
  label: string;
  /** The real button cannot be clicked (Fork on an engine without session forking), and why. */
  disabled: string | null;
}

/** What the hidden item currently says about itself. */
function stateOf(row: HTMLElement | null, id: string): ItemState {
  const el = itemOf(row, id);
  const none: ItemState = { value: '', label: '', disabled: null };
  if (!el) return none;
  const button = el.matches('button, [role="button"]') ? el : el.querySelector<HTMLElement>('button, [role="button"]') ?? el;
  const disabled = button instanceof HTMLButtonElement && button.disabled ? (button.title || 'Unavailable') : null;
  const label = button.getAttribute('aria-label') ?? '';
  let value = '';
  if (button.getAttribute('aria-pressed') === 'true') value = 'Open';
  // A pinned plugin fact's row shows what the chip says, so hiding it costs nothing: its
  // `data-header-value` when it gives one (the time pill's exact "You 2h 46m · Agent 8h 26m"
  // behind its "2h" and "8h"), else its text.
  else if (id.startsWith(SLOT_ID_PREFIX)) value = (button.dataset.headerValue || button.textContent || '').replace(/\s+/g, ' ').trim();
  return { value, label, disabled };
}

/** The live state of one hidden item, re-read whenever the item changes. */
function useItemState(rowRef: RefObject<HTMLElement | null>, id: string): ItemState {
  const [state, setState] = useState(() => stateOf(rowRef.current, id));
  useEffect(() => {
    const el = itemOf(rowRef.current, id);
    const read = () => setState(stateOf(rowRef.current, id));
    read();
    if (!el || typeof MutationObserver === 'undefined') return;
    // Not for the mark of held motion (a chip's dot, at every hide and show of Home): it changes nothing read here.
    const mo = new MutationObserver(exceptMotionMarks(read));
    mo.observe(el, { subtree: true, attributes: true, characterData: true, childList: true });
    return () => mo.disconnect();
  }, [rowRef, id]);
  return state;
}

interface MoreMenuProps {
  /** `.session-meta-row-2`, where the hidden items live. */
  rowRef: RefObject<HTMLElement | null>;
  /** Hidden chip and window button ids, in row order. Renders nothing when empty. */
  ids: string[];
  /** Ids on the row only as spacers (taskControlSlot in header-record-gate.ts): folded
   *  like the rest, but never a row of the menu nor part of its count. */
  spacerIds?: ReadonlySet<string>;
}

export function SessionHeaderMoreMenu({ rowRef, ids: folded, spacerIds }: MoreMenuProps) {
  const ids = spacerIds ? folded.filter((id) => !spacerIds.has(id)) : folded;
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  // Changed folded in here and open lights the "···" chip.
  const changed = useItemState(rowRef, 'changed');
  // A row drawn again from its kept fit renders this chip in its first render, before the row has
  // a box to read an item's own name from (a pinned fact's title, the App's): named again after it.
  const [, rename] = useReducer((n: number) => n + 1, 0);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as the chip mounts
  useEffect(() => { if (folded.length > 0) rename(); }, []);
  const placement = useMenuPlacement(open, buttonRef, menuRef, {
    align: 'left', preferSide: 'down', minHeight: 100, onAnchorLost: () => setOpen(false),
  });

  // One overlay layer: a press outside closes it, Escape closes it and returns
  // the focus to the chip.
  useOverlayLayer({
    passOutsideClick: true,
    open,
    refs: [menuRef, buttonRef],
    onClose: (reason) => {
      setOpen(false);
      if (reason === 'escape') buttonRef.current?.focus();
    },
  });
  useEffect(() => {
    if (!open) return;
    // Keyboard: focus lands on the first row and arrows move. The hidden chips
    // left the tab order with their display, so this menu is the keyboard's only
    // way to them.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const rows = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? []);
      if (!rows.length) return;
      e.preventDefault();
      const at = rows.indexOf(document.activeElement as HTMLElement);
      rows[(at + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length]?.focus();
    };
    document.addEventListener('keydown', onKey);
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  // The menu lists what is hidden; when the row widens and nothing is, it goes.
  useEffect(() => { if (ids.length === 0) setOpen(false); }, [ids.length]);

  const choose = useCallback((id: string) => {
    setOpen(false);
    activate(rowRef.current, id);
  }, [rowRef]);

  if (folded.length === 0) return null;
  // Only spacers are folded: the chip keeps its place for the row's sake (the fit
  // counted it), as one more spacer.
  if (ids.length === 0) {
    return (
      <button type="button" className={`${HEADER_TOOL_CLASS} session-header-more-btn`} data-header-more="true" {...TASK_SLOT_SPACER}>
        {ICON_MORE}
      </button>
    );
  }
  // Window buttons, and a fixed one a very narrow row moved here (Locate, Watch), list after the views.
  const isButton = (id: string) => TOOL_ITEMS[id]?.kind === 'window' || TOOL_ITEMS[id]?.kind === 'fixed';
  const views = ids.filter((id) => !isButton(id));
  const windows = ids.filter(isButton);
  const label = (id: string) => nameOf(rowRef.current, id);
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`${HEADER_TOOL_CLASS} session-header-more-btn`}
        // Open, or holding the open Changed view: "..." reads on, as the open view's key would.
        data-on={open || (ids.includes('changed') && changed.value === 'Open') ? 'true' : undefined}
        data-header-more="true"
        data-testid="session-header-more-btn"
        onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`More (${ids.length})`}
        title={`More: ${ids.map(label).join(', ')}`}
      >
        {ICON_MORE}
      </button>
      {open && createPortal(
        <div
          ref={menuRef}
          className="task-kebab-menu session-header-more-menu wn-overlay wn-menu"
          role="menu"
          style={menuPlacementStyle(placement)}
          // A portal escapes clipping, not bubbling: the header's own handlers
          // (its context menu, the column's drag) must not see these clicks.
          onPointerDown={(e) => e.stopPropagation()}
          data-testid="session-header-more-menu"
        >
          {views.map((id) => <MoreRow key={id} id={id} rowRef={rowRef} onChoose={choose} />)}
          {views.length > 0 && windows.length > 0 && <div className="task-kebab-divider" />}
          {windows.map((id) => <WindowRow key={id} id={id} rowRef={rowRef} onChoose={choose} />)}
        </div>,
        document.body,
      )}
    </>
  );
}

function MoreRow({ id, rowRef, onChoose }: { id: string; rowRef: RefObject<HTMLElement | null>; onChoose: (id: string) => void }) {
  const { value, disabled } = useItemState(rowRef, id);
  const name = nameOf(rowRef.current, id);
  return (
    <button
      type="button"
      className="task-kebab-item"
      role="menuitem"
      // A disabled chip (Fork on an engine without session forking, Fork or Board
      // while the session record loads) stays a disabled row, with the chip's own
      // reason as its hover text.
      disabled={!!disabled}
      title={disabled ?? undefined}
      onClick={(e) => { e.stopPropagation(); onChoose(id); }}
      data-testid={`session-header-more-item-${id}`}
      data-state={value || undefined}
    >
      <span className="task-kebab-icon" aria-hidden="true">{HEADER_ITEM_ICONS[id] ?? <MirroredIcon from={itemOf(rowRef.current, id)} fallback={TAG_ICON} />}</span>
      <span className="session-header-more-name">{name}</span>
      {value && <span className="session-header-more-value">{value}</span>}
    </button>
  );
}

/** A hidden window button's row in the "..." menu, with the button's icon and its live label. */
function WindowRow({ id, rowRef, onChoose }: { id: string; rowRef: RefObject<HTMLElement | null>; onChoose: (id: string) => void }) {
  const { value, label: ariaLabel, disabled } = useItemState(rowRef, id);
  const label = TOOL_ITEMS[id]?.name ?? ariaLabel ?? id;
  return (
    <button
      type="button"
      className="task-kebab-item"
      role="menuitem"
      disabled={!!disabled}
      title={disabled ?? undefined}
      onClick={(e) => { e.stopPropagation(); onChoose(id); }}
      data-testid={`session-header-more-item-${id}`}
      data-state={value || undefined}
    >
      <span className="task-kebab-icon" aria-hidden="true">{HEADER_ITEM_ICONS[id] ?? <MirroredIcon from={itemOf(rowRef.current, id)} fallback={TAG_ICON} />}</span>
      <span className="session-header-more-name">{label}</span>
    </button>
  );
}

/**
 * Each header item's icon in the "..." menu, the same as its row in the session menu: the chips draw
 * only their words on the header line, so their row needs its own (2026-11-26: Terminal and Board
 * drew an empty icon slot). An item not listed here (a plugin's pinned fact, Last activity) shows
 * the icon its real button draws, or a tag when it draws none. tests/web/menu-row-icons.test.ts
 * checks that every chip and window item is listed.
 */
const HEADER_ITEM_ICONS: Record<string, ReactNode> = {
  plan: PLAN_ICON, fork: FORK_ICON, changed: ICON_FILE, files: ICON_FOLDER_OUTLINE, terminal: ICON_TERMINAL,
  board: BOARD_ICON, threads: THREADS_ICON, app: APPS_ICON, search: ICON_SEARCH, minimize: ICON_MINIMIZE,
};
