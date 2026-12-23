/**
 * FilterOverflowMenu: one filter-row chip (`FilterChipView`, shared by the
 * row and this menu) and the small portalled `.fb-overflow-menu` that lists
 * the chips the row's two lines could not hold (spec 5.4, G33). Every row in
 * the menu behaves like the row's chip: the body opens the chip menu, the x
 * removes the filter. `StaticFilterChip` is the same chip where no menu stands
 * behind it (the /tasks strip): an applied filter has ONE look
 * (tests/web/filter-chip-one-look.test.ts).
 */
import { useRef, type KeyboardEvent, type RefObject } from 'react';
import '@/styles/filter-bar-row.css';
import { createPortal } from 'react-dom';
import { ICON_CROSS } from '../common/Icons';
import { MenuCaret } from '@/components/controls';
import { useMenuPlacement, menuPlacementStyle } from '@/hooks/useMenuPlacement';
import { useOverlayLayer, type OverlayCloseReason } from '@/hooks/useOverlayLayer';
import { MISSING_VALUE_TITLE } from './filter-bar-model';
import type { FilterChip, FilterDim } from './filter-bar-types';

export type RemoveHow = 'pointer' | 'keyboard';

/** Blocked and Time window chips show only the value (G26). */
export function chipShowsDim(dim: FilterDim): boolean {
  return dim !== 'blocked' && dim !== 'time';
}

export function chipFullText(chip: FilterChip): string {
  return `${chip.label}: ${chip.value}`;
}

export interface FilterChipViewProps {
  chip: FilterChip;
  menuOpen: boolean;
  onOpenMenu(anchor: HTMLElement): void;
  onRemove(how: RemoveHow): void;
}

/** Backspace or Delete on a chip removes its filter. */
function removeKey(onRemove: (how: RemoveHow) => void) {
  return (e: KeyboardEvent) => {
    if (e.key !== 'Backspace' && e.key !== 'Delete') return;
    e.preventDefault();
    e.stopPropagation();
    onRemove('keyboard');
  };
}

/**
 * A chip's remove part, after its divider: the one piece every filter chip ends with. `name` is
 * what it removes, enough to tell two chips apart: the property on the row (one chip a property),
 * the property and the value on the /tasks strip (one chip a value).
 */
function ChipRemove({ name, onRemove }: { name: string; onRemove(how: RemoveHow): void }) {
  return (
    <button
      type="button"
      className="fb-chip-x"
      tabIndex={0}
      aria-label={`Remove ${name} filter`}
      title="Remove"
      onClick={(e) => onRemove(e.detail > 0 ? 'pointer' : 'keyboard')}
      onKeyDown={removeKey(onRemove)}
    >
      {ICON_CROSS}
    </button>
  );
}

export interface StaticFilterChipProps {
  chipKey: string;
  label: string;
  value: string;
  /** The value says it all (a time window): the chip shows no name before it, as the row's does. */
  valueOnly?: boolean;
  onRemove(how: RemoveHow): void;
}

/**
 * A filter chip with no menu behind it (the /tasks strip, whose values change in the View
 * panel): the row chip's look, with words that are not a key and no caret.
 */
export function StaticFilterChip({ chipKey, label, value, valueOnly, onRemove }: StaticFilterChipProps) {
  return (
    <div className="fb-chip" data-chip-key={chipKey}>
      <span className="fb-chip-text" title={`${label}: ${value}`}>
        {!valueOnly && <span className="fb-chip-dim">{`${label}: `}</span>}
        <span className="fb-chip-val">{value}</span>
      </span>
      <ChipRemove name={`${label}: ${value}`} onRemove={onRemove} />
    </div>
  );
}

export function FilterChipView({ chip, menuOpen, onOpenMenu, onRemove }: FilterChipViewProps) {
  const bodyRef = useRef<HTMLButtonElement>(null);
  const onKey = removeKey(onRemove);
  const full = chipFullText(chip);
  return (
    <div className="fb-chip" data-chip-dim={chip.dim}>
      <button
        ref={bodyRef}
        type="button"
        className="fb-chip-body"
        // Explicit tab stop: WebKit skips plain buttons on Tab (F09).
        tabIndex={0}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-label={`${full}, change`}
        title={chip.missing ? MISSING_VALUE_TITLE : `${chip.label}: ${chip.title}`}
        onClick={() => { if (bodyRef.current) onOpenMenu(bodyRef.current); }}
        onKeyDown={onKey}
      >
        {chipShowsDim(chip.dim) && <span className="fb-chip-dim">{`${chip.label}: `}</span>}
        <span className={`fb-chip-val${chip.missing ? ' is-missing' : ''}`} title={chip.title}>{chip.value}</span>
        <MenuCaret className="fb-chip-caret" />
      </button>
      <ChipRemove name={chip.label} onRemove={onRemove} />
    </div>
  );
}

export interface FilterOverflowMenuProps {
  anchorRef: RefObject<HTMLElement | null>;
  chips: readonly FilterChip[];
  chipMenuDim: FilterDim | null;
  onOpenChipMenu(dim: FilterDim, anchor: HTMLElement): void;
  onRemove(chip: FilterChip, how: RemoveHow): void;
  onClose(reason: OverlayCloseReason): void;
}

export function FilterOverflowMenu({ anchorRef, chips, chipMenuDim, onOpenChipMenu, onRemove, onClose }: FilterOverflowMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const placement = useMenuPlacement(true, anchorRef, ref, { align: 'start', minHeight: 80, onAnchorLost: () => onClose('outside') });
  useOverlayLayer({
    open: true,
    refs: [ref, anchorRef],
    exemptSelectors: ['.fb-chip-menu'],
    onClose: (reason) => {
      onClose(reason);
      if (reason === 'escape') anchorRef.current?.focus({ preventScroll: true });
    },
  });
  return createPortal(
    <div
      ref={ref}
      className="fb-overflow-menu tp-pop wn-overlay"
      role="dialog"
      aria-label="More active filters"
      style={menuPlacementStyle(placement)}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {chips.map((chip) => (
        <FilterChipView
          key={chip.dim}
          chip={chip}
          menuOpen={chipMenuDim === chip.dim}
          onOpenMenu={(anchor) => onOpenChipMenu(chip.dim, anchor)}
          onRemove={(how) => onRemove(chip, how)}
        />
      ))}
    </div>,
    document.body,
  );
}
