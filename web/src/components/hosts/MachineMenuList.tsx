/**
 * The list of machines inside a machine menu: one heading, then each machine a picked row
 * (standard.md "Choice controls": the current one's name coloured at weight 500, the others 400, no
 * check mark) with its status dot and one grey line: what picking it does, or why it cannot be
 * picked. A row that cannot be picked is the menu's standard unavailable row: its words greyed, no
 * dot, no hover fill; the arrows still reach it so the keyboard reads its reason, and Enter or Space
 * does nothing. A long machine name wraps, never cut.
 *
 * A plugin's "Runs on" row (MachinePicker, its own key and menu). A new session draft's "Runs on"
 * (DraftWhereRow) keeps its own list while the experiment plugin_backend_on_host runs, so nothing
 * changes there for anyone with it off; it takes this list when the experiment ends.
 *
 * The keyboard moves the focus and scrolls the row it lands on into view (a capped menu scrolls
 * inside); a press never scrolls it (utils/menu-press-focus.ts covers a listbox's options too).
 */
import { forwardRef, useImperativeHandle, useRef, type KeyboardEvent } from 'react';
import { MenuHeading } from '@/components/common/MenuHeading';
import { HostStatusDot } from '@/components/sessions/path-selector/HostStatusDot';
import '@/styles/pick-and-nav.css';
import '@/styles/machine-picker.css';

export interface MachineMenuOption {
  /** '' for Automatic. */
  key: string;
  name: string;
  detail: string;
  enabled: boolean;
  picked: boolean;
  dot: 'on' | 'off' | null;
}

export interface MachineMenuListHandle {
  /** Focus the current row (else the first) and bring it into view: a menu opened from the keyboard. */
  focusCurrent: () => void;
}

/** Focus a row without the engine's own scroll, then bring it into view inside its menu only; the
    last row brings the note under it too, so the list reads as ended (no fade left). */
function focusRow(row: HTMLElement | undefined): void {
  if (!row) return;
  row.focus({ preventScroll: true });
  row.scrollIntoView?.({ block: 'nearest' });
  const note = row.nextElementSibling;
  if (note?.classList.contains('machine-menu-note')) note.scrollIntoView?.({ block: 'nearest' });
}

export const MachineMenuList = forwardRef<MachineMenuListHandle, {
  id?: string;
  /** The heading, and the list's accessible name. */
  heading: string;
  options: readonly MachineMenuOption[];
  onPick: (option: MachineMenuOption) => void;
  rowTestId: (key: string) => string;
  /** One quiet line under the rows (what a pick means where it is not plain). */
  note?: string | null;
  /** Where the note's steps are written (a web link, opened in a new tab). */
  noteLink?: { label: string; href: string } | null;
  testId?: string;
}>(function MachineMenuList({ id, heading, options, onPick, rowTestId, note, noteLink, testId }, ref) {
  const listRef = useRef<HTMLDivElement>(null);
  const rows = () => [...(listRef.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];
  useImperativeHandle(ref, () => ({
    focusCurrent: () => focusRow(rows().find((r) => r.getAttribute('aria-selected') === 'true') ?? rows()[0]),
  }));
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const list = rows();
    const at = list.indexOf(document.activeElement as HTMLElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? list.length - 1
      : event.key === 'ArrowDown' ? (at + 1) % list.length : (at - 1 + list.length) % list.length;
    focusRow(list[next]);
  };
  return (
    <div ref={listRef} id={id} role="listbox" aria-label={heading} className="machine-menu-list" data-testid={testId} onKeyDown={onKey}>
      <MenuHeading>{heading}</MenuHeading>
      {options.map((o) => (
        <button
          key={o.key || 'automatic'}
          type="button"
          role="option"
          aria-selected={o.picked}
          aria-disabled={!o.enabled || undefined}
          data-pick="true"
          data-testid={rowTestId(o.key || 'automatic')}
          className="machine-pick-row wn-pick-row"
          onClick={() => { if (o.enabled) onPick(o); }}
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
      {note && (
        <p className="machine-menu-note">
          {note}
          {noteLink && <>{' '}<a className="machine-menu-note-link" href={noteLink.href} target="_blank" rel="noreferrer" data-testid={testId ? `${testId}-note-link` : undefined}>{noteLink.label}</a></>}
        </p>
      )}
    </div>
  );
});
