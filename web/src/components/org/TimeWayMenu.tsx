/**
 * By thread / By conversation as one key with a menu: what a narrow bar over lighter cards has beside List / Tree / Time in
 * place of the two-part switch on a line of its own (threads_light_card; thread-light-bar.css shows one of the two, by the bar's
 * width). The same choice, the same words.
 */
import { useRef } from 'react';
import { ContextMenu } from '@/components/common/ContextMenu';
import { MenuCaret } from '@/components/controls';
import { useMenuButton } from '@/components/settings/sections/useMenuButton';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { KEEPS_WRITING } from '@/utils/composer-caret-keep';
import type { TimeWay } from './thread-time-model';

export function TimeWayMenu({ way, ways, onPick }: { way: TimeWay; ways: ReadonlyArray<{ value: TimeWay; label: string }>; onPick: (way: TimeWay) => void }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const button = useLeanCallback(() => anchor.current?.querySelector<HTMLButtonElement>('button') ?? null, []);
  const { menu, buttonProps, close } = useMenuButton(button);
  return (
    <span ref={anchor} className="thread-light-way">
      <button type="button" className="btn btn-sm" data-testid="thread-time-way" title="Order by time" {...KEEPS_WRITING} {...buttonProps}>
        <span className="thread-light-way-name">{ways.find((w) => w.value === way)?.label}</span><MenuCaret />
      </button>
      {menu && (
        <ContextMenu
          point={menu} anchorRef={anchor} ariaLabel="Order by time" testId="thread-time-way-menu" returnFocus={button()} highlightFirst={menu.keys} onClose={close}
          items={ways.map((w) => ({ key: w.value, label: w.label, checked: w.value === way, onSelect: () => { if (w.value !== way) onPick(w.value); } }))}
        />
      )}
    </span>
  );
}
