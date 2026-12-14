import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Checkbox } from '@/components/controls';
import { useMenuPlacement, menuPlacementStyle } from '@/hooks/useMenuPlacement';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import {
  TP_DEFAULT_COLUMNS, offerColumns, toggleColumn,
  type ColumnScope, type TpColumnId,
} from './tasks-table-columns';

interface TasksColumnsMenuProps {
  columns: readonly TpColumnId[];
  scope: ColumnScope;
  onChange: (next: TpColumnId[]) => void;
}

/**
 * The "choose columns" control at the right end of the table header: a portalled
 * checklist of every optional column (placed by useMenuPlacement, so it never runs
 * off-screen), plus a reset to the shipped layout. Title is not listed — it is the
 * one column that cannot be turned off.
 */
export function TasksColumnsMenu({ columns, scope, onChange }: TasksColumnsMenuProps) {
  const [open, setOpen] = useState(false);
  // On a phone the menu joins the phone layer, so its link key takes a finger (buttons.css).
  const phone = usePhoneLayout();
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const placement = useMenuPlacement(open, btnRef, menuRef, { onAnchorLost: () => setOpen(false) });

  useOverlayLayer({ passOutsideClick: true, open, refs: [menuRef, btnRef], onClose: () => setOpen(false) });

  const offers = offerColumns(columns, scope);
  const isDefault = columns.length === TP_DEFAULT_COLUMNS.length
    && TP_DEFAULT_COLUMNS.every((id) => columns.includes(id));

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className="btn btn-icon btn-sm tp-cols-btn"
        title="Choose columns"
        aria-label="Choose columns"
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid="tasks-columns-btn"
        onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" />
          <path d="M6 2.5v11M10 2.5v11" />
        </svg>
      </button>
      {open && createPortal(
        <div
          ref={menuRef}
          className={`tp-cols-popover wn-menu wn-overlay${phone ? ' is-phone-layer' : ''}`}
          role="menu"
          data-testid="tasks-columns-menu"
          style={menuPlacementStyle(placement)}
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="tp-cols-head wn-menu-heading">Columns</div>
          {offers.map(({ def, checked, disabledReason }) => (
            <label
              key={def.id}
              className={`tp-cols-opt${disabledReason ? ' disabled' : ''}`}
              data-column={def.id}
              title={disabledReason}
            >
              <Checkbox
                checked={checked && !disabledReason}
                disabled={!!disabledReason}
                onChange={() => onChange(toggleColumn(columns, def.id))}
              />
              <span>{def.label}</span>
            </label>
          ))}
          <div className="tp-cols-reset-line">
            <button
              type="button"
              className="btn btn-link btn-sm"
              disabled={isDefault}
              onClick={() => { onChange([...TP_DEFAULT_COLUMNS]); }}
            >
              Reset to default
            </button>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
