/**
 * The machine picker: a key that names the machine, and a menu of machines (MachineMenuList: each a
 * picked row with its status dot and one grey line, what picking it does or why it cannot be picked).
 * The menu is the family's (`wn-overlay wn-menu`), placed by useMenuPlacement (it flips at the
 * window's edge and caps its height, scrolling, its foot faded while more rows are below:
 * useMoreBelow) and closed through useOverlayLayer (Escape gives the focus back to the key; a press
 * outside closes it and that click is swallowed, so it never also works the control under it).
 *
 * Used by a plugin's "Runs on" row (apps-page/PluginRunsOnGroup.tsx).
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { menuPlacementStyle, useMenuPlacement } from '@/hooks/useMenuPlacement';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { useMoreBelow } from '@/hooks/useMoreBelow';
import { SettingsButton } from '@/components/settings/inputs/SettingsButton';
import { MachineMenuList, type MachineMenuListHandle, type MachineMenuOption } from './MachineMenuList';

export type MachinePickerOption = MachineMenuOption;

export function MachinePicker({ label, heading, options, note, noteLink, disabled = false, busy = false, onPick, testId, ariaLabel, describedBy }: {
  /** What the key shows: the current choice. */
  label: string;
  /** The menu's heading, and its accessible name. */
  heading: string;
  options: readonly MachinePickerOption[];
  /** One quiet line under the rows. */
  note?: string | null;
  /** Where the note's steps are written. */
  noteLink?: { label: string; href: string } | null;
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
  const listRef = useRef<MachineMenuListHandle>(null);
  const [open, setOpen] = useState(false);
  const byKey = useRef(false);
  const listId = useId();
  const placement = useMenuPlacement(open, keyRef, menuRef, { preferSide: 'down', align: 'right', gap: 4, minHeight: 120, onAnchorLost: () => setOpen(false) });
  const more = useMoreBelow(menuRef, [open, placement, options.length]);
  useOverlayLayer({
    open,
    refs: [menuRef, keyRef],
    onClose: (reason) => {
      setOpen(false);
      if (reason === 'escape') focusKey();
    },
  });
  // Opened from the keyboard: the focus lands on the current choice, in view.
  useEffect(() => {
    if (!open || !placement || !byKey.current) return;
    byKey.current = false;
    listRef.current?.focusCurrent();
  }, [open, placement]);
  const close = () => { setOpen(false); focusKey(); };
  const onMenuKey = (event: KeyboardEvent) => {
    // The menu is one stop: Tab leaves it, back on the key.
    if (event.key === 'Tab') { event.preventDefault(); close(); }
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
        caret
        data-testid={testId}
        onClick={(event) => {
          byKey.current = event.detail === 0;
          setOpen((v) => !v);
        }}
      >
        {label}
      </SettingsButton>
    </span>
    {open && createPortal(
      <div
        ref={menuRef}
        className="wn-overlay wn-menu machine-picker-menu"
        data-testid={`${testId}-menu`}
        data-more={more ? 'true' : undefined}
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={onMenuKey}
        style={{ ...menuPlacementStyle(placement), zIndex: 'var(--z-menu)' }}
      >
        <MachineMenuList
          ref={listRef}
          id={listId}
          heading={heading}
          options={options}
          note={note}
          noteLink={noteLink}
          rowTestId={(key) => `${testId}-option-${key}`}
          onPick={(o) => { close(); if (!o.picked) onPick(o.key); }}
        />
      </div>,
      document.body,
    )}
  </>;
}
