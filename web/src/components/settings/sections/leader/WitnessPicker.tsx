/**
 * One witness's place in a setup (SetupPanel.tsx): a key with the picked place's name and a caret, opening the shared
 * menu (ContextMenu, placed under the key by useMenuPlacement) of every place a witness may be kept: each with one line
 * of what it is, the picked one checked, one already picked in another slot or one that cannot keep a witness disabled
 * with why (the menu's reason line under it). The menu's last line says how the list is made.
 */
import { useRef } from 'react';
import { ContextMenu } from '@/components/common/ContextMenu';
import type { SetupPlace } from '@/api/leader-hosts';
import { SettingsButton } from '../../inputs/SettingsButton';
import { useMenuButton } from '../useMenuButton';
import type { Names } from './leader-hosts-model';
import { placeLine } from './setup-model';

function Item({ title, sub }: { title: string; sub?: string }) {
  return (
    <span className="rh-add-item">
      <span className="rh-add-item-title">{title}</span>
      {sub && <>{' '}<span className="rh-add-item-sub">{sub}</span></>}
    </span>
  );
}

const buttonIn = (anchor: HTMLElement | null) => anchor?.querySelector<HTMLButtonElement>('button') ?? null;

export function WitnessPicker({ slot, places, picks, names, disabled, onPick }: {
  slot: number;
  places: readonly SetupPlace[];
  picks: readonly (string | null)[];
  names: Names;
  disabled?: boolean;
  onPick: (key: string) => void;
}) {
  const anchor = useRef<HTMLSpanElement>(null);
  const { menu, buttonProps, close } = useMenuButton(() => buttonIn(anchor.current));
  const current = places.find((p) => p.key === picks[slot]);
  return (
    <span ref={anchor} className="rh-add-anchor">
      <SettingsButton caret disabled={disabled} data-testid={`rh-setup-witness-${slot + 1}`} aria-label={`Witness ${slot + 1}: ${current?.label ?? 'not picked'}`} {...buttonProps}>
        {current?.label ?? 'Pick a place'}
      </SettingsButton>
      {menu && (
        <ContextMenu
          point={menu}
          anchorRef={anchor}
          ariaLabel={`Witness ${slot + 1}`}
          testId="rh-setup-witness-menu"
          className="rh-add-menu rh-setup-witness-menu"
          returnFocus={buttonIn(anchor.current)}
          highlightFirst={menu.keys}
          onClose={close}
          items={[
            { key: 'head', label: `Witness ${slot + 1}`, section: true },
            ...places.map((p) => {
              const w = placeLine(p, slot, picks, names);
              // A disabled place's why is the menu's own reason line under it (its `title`), never its sub line too.
              return { key: p.key, label: <Item title={p.label} sub={w.disabled ? undefined : w.line} />, checked: picks[slot] === p.key, disabled: w.disabled, ...(w.disabled ? { title: w.line } : {}), onSelect: () => onPick(p.key) };
            }),
            { key: 'how', label: 'Machines from Remote Hosts and the Cloud companion, each once by its machine id.', info: true },
          ]}
        />
      )}
    </span>
  );
}
