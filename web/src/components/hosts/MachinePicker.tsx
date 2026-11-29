/**
 * The machine picker: a key that names the machine, and a menu of machines, each a picked row
 * (standard.md "Choice controls": the current one's name coloured at weight 500, the others 400, no
 * check mark) with its status dot and one grey line: what picking it does, or why it cannot be
 * picked. A row that cannot be picked is the menu's standard unavailable row: its words greyed, no
 * dot, no hover fill; the arrows still reach it so the keyboard reads its reason, and Enter or Space
 * does nothing. The menu is the family's (`wn-overlay wn-menu`), placed by useMenuPlacement (it
 * flips at the window's edge and caps its height, scrolling) and closed through useOverlayLayer
 * (Escape gives the focus back to the key). A long machine name wraps, never cut.
 *
 * Used by a plugin's "Runs on" row (apps-page/PluginRunsOnGroup.tsx).
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { menuPlacementStyle, useMenuPlacement } from '@/hooks/useMenuPlacement';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { MenuCaret } from '@/components/controls';
import { SettingsButton } from '@/components/settings/inputs/SettingsButton';
import { MenuHeading } from '@/components/common/MenuHeading';
import { HostStatusDot } from '@/components/sessions/path-selector/HostStatusDot';
import '@/styles/pick-and-nav.css';
import '@/styles/machine-picker.css';

export interface MachinePickerOption {
  /** '' for Automatic. */
  key: string;
  name: string;
  detail: string;
  enabled: boolean;
  picked: boolean;
  dot: 'on' | 'off' | null;
}

export function MachinePicker({ label, heading, options, disabled = false, busy = false, onPick, testId, ariaLabel, describedBy }: {
  /** What the key shows: the current choice. */
  label: string;
  /** The menu's heading, and its accessible name. */
  heading: string;
  options: readonly MachinePickerOption[];
  disabled?: boolean;
  busy?: boolean;
  onPick: (key: string) => void;
  testId: string;
  ariaLabel: string;
  /** The id of the line that says why (the row's help). */
  describedBy?: string;
}) {
  // The key is the family's button (SettingsButton, as the Kind picker's); its wrapper anchors the menu.
  const keyRef = useRef<HTMLSpanElement>(null);
  const focusKey = () => keyRef.current?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
  const menuRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const byKey = useRef(false);
  const listId = useId();
  const placement = useMenuPlacement(open, keyRef, menuRef, { preferSide: 'down', align: 'right', gap: 4, minHeight: 120, onAnchorLost: () => setOpen(false) });
  useOverlayLayer({
    passOutsideClick: true,
    open,
    refs: [menuRef, keyRef],
    onClose: (reason) => {
      setOpen(false);
      if (reason === 'escape') focusKey();
    },
  });
  const rows = () => [...(menuRef.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];
  // Opened from the keyboard: the focus lands on the current choice.
  useEffect(() => {
    if (!open || !placement || !byKey.current) return;
    byKey.current = false;
    (rows().find((r) => r.getAttribute('aria-selected') === 'true') ?? rows()[0])?.focus({ preventScroll: true });
  }, [open, placement]);
  const close = () => { setOpen(false); focusKey(); };
  const onMenuKey = (event: KeyboardEvent) => {
    const list = rows();
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const at = list.indexOf(document.activeElement as HTMLElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? list.length - 1
        : event.key === 'ArrowDown' ? (at + 1) % list.length : (at - 1 + list.length) % list.length;
      list[next]?.focus({ preventScroll: true });
    } else if (event.key === 'Tab') {
      // The menu is one stop: Tab leaves it, back on the key.
      event.preventDefault();
      close();
    }
  };
  const pick = (o: MachinePickerOption) => {
    if (!o.enabled) return;
    close();
    if (!o.picked) onPick(o.key);
  };
  return <>
    <span ref={keyRef}>
      <SettingsButton
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={`${ariaLabel}: ${label}`}
        aria-describedby={describedBy}
        // Resting (nothing to pick) or saving a pick: Tab still reaches it and the row says why.
        disabled={disabled}
        busy={busy}
        holdFocus
        data-testid={testId}
        onClick={(event) => {
          byKey.current = event.detail === 0;
          setOpen((v) => !v);
        }}
      >
        {label}
        <MenuCaret />
      </SettingsButton>
    </span>
    {open && createPortal(
      <div
        ref={menuRef}
        id={listId}
        className="wn-overlay wn-menu machine-picker-menu"
        role="listbox"
        aria-label={heading}
        data-testid={`${testId}-menu`}
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={onMenuKey}
        style={{ ...menuPlacementStyle(placement), zIndex: 'var(--z-menu)' }}
      >
        <MenuHeading>{heading}</MenuHeading>
        {options.map((o) => (
          <button
            key={o.key || 'automatic'}
            type="button"
            role="option"
            aria-selected={o.picked}
            aria-disabled={!o.enabled || undefined}
            data-pick="true"
            data-testid={`${testId}-option-${o.key || 'automatic'}`}
            className="machine-pick-row wn-pick-row"
            onClick={() => pick(o)}
            onKeyDown={(event) => { if ((event.key === 'Enter' || event.key === ' ') && !o.enabled) event.preventDefault(); }}
          >
            <span className="machine-pick-dot" aria-hidden={o.dot ? undefined : true}>
              {o.dot && <HostStatusDot dot={{ kind: o.dot === 'on' ? 'connected' : 'off', title: o.dot === 'on' ? `${o.name} is online` : `${o.name} is not connected` }} />}
            </span>
            <span className="machine-pick-text">
              <span className="machine-pick-name wn-title wn-pick-name">{o.name}</span>
              <span className="machine-pick-detail">{o.detail}</span>
            </span>
          </button>
        ))}
      </div>,
      document.body,
    )}
  </>;
}
