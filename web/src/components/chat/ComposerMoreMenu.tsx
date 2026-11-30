import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useMenuPlacement, menuPlacementStyle } from '@/hooks/useMenuPlacement';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { DisclosureChevron } from '@/components/controls';
import { ICON_MORE } from '@/components/common/Icons';
import '@/styles/composer-more.css';

/**
 * A row of the "+" menu that opens a flyout beside it: More actions (the rare actions, so opening
 * them never grows the add menu), or a row that picks one of a few values (Threads: Off, On, Only),
 * which names its current value before the chevron.
 */
export function ComposerMoreMenu({ children, icon = ICON_MORE, label = 'More actions', value, menuLabel = 'More composer actions', testId }: {
  children: ReactNode;
  icon?: ReactNode;
  label?: string;
  /** The current value, said on the row (a choice row). */
  value?: string;
  menuLabel?: string;
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const byKeyRef = useRef(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const placement = useMenuPlacement(open, buttonRef, menuRef, {
    // Beside the "+" menu, like a submenu, so its rows stay readable; flipped
    // back over it only where the window has no room (a phone).
    align: 'left', preferSide: 'up', minHeight: 120,
    onAnchorLost: () => setOpen(false),
  });
  useOverlayLayer({
    open, refs: [menuRef, buttonRef], passOutsideClick: true,
    onClose: (reason) => {
      setOpen(false);
      if (reason === 'escape') buttonRef.current?.focus({ preventScroll: true });
    },
  });
  const items = () => [...(menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];
  // Opened from the keyboard: focus lands on its first row.
  useEffect(() => {
    if (open && placement && byKeyRef.current) { byKeyRef.current = false; items()[0]?.focus({ preventScroll: true }); }
  }, [open, placement]);
  const onMenuKey = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const rows = items();
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const next = event.key === 'ArrowDown' ? (at + 1) % rows.length : (at - 1 + rows.length) % rows.length;
    rows[next]?.focus({ preventScroll: true });
  };
  // A flyout opened from the side thread's own composer belongs to that drawer.
  const scope = open && buttonRef.current?.closest('.side-question-popover') ? 'side-question' : undefined;
  return <>
    <button ref={buttonRef} type="button" role="menuitem" className="chat-plus-menu-item"
      aria-haspopup="menu" aria-expanded={open}
      data-testid={testId}
      onClick={(event) => { byKeyRef.current = event.detail === 0; setOpen((was) => !was); }}
      // A submenu opens on the right arrow too, from the keys.
      onKeyDown={(event) => { if (event.key === 'ArrowRight' && !open) { event.preventDefault(); byKeyRef.current = true; setOpen(true); } }}>
      <span className="chat-plus-menu-key" aria-hidden="true">{icon}</span>
      <span>{label}</span>
      {value && <span className="chat-plus-menu-control-value">{value}</span>}
      {/* The one chevron every row that opens more ends with (standard.md, Big menus). */}
      <DisclosureChevron className="chat-plus-menu-chevron" />
    </button>
    {open && createPortal(<div ref={menuRef} role="menu" aria-label={menuLabel}
      className="chat-plus-menu chat-plus-more-flyout wn-overlay wn-menu" style={menuPlacementStyle(placement)}
      data-composer-scope={scope} onKeyDown={onMenuKey}
      onPointerDown={(event) => event.stopPropagation()}>
      {children}
    </div>, document.body)}
  </>;
}
