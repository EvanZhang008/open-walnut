/**
 * Where the reader is, in the bar over a list of lighter cards (threads_light_card). A long card scrolls its own headings away, so
 * the bar shows both: the thread's name once its card's head has left the top, and the Request once its title has too
 * (light-where.ts). In a wide row it stands between the counts and Clear all; in a narrow one it is a line of its own right under
 * the bar, whose room every jump keeps (thread-list-bar-model.ts BAR_LINE). It comes and goes over the list, never in it, so
 * nothing he reads moves for it.
 *
 * A press opens what of that card still waits for the user: its top, and each Request with something waiting, gone to as the bar's own
 * keys go. Drawn anew by itself alone: the bar's one look a frame (useLightBar.ts) tells it, and the list hears nothing.
 */
import { memo, useEffect, useRef, useState } from 'react';
import { ContextMenu, type ContextMenuItem } from '@/components/common/ContextMenu';
import { MenuCaret } from '@/components/controls';
import { useMenuButton } from '@/components/settings/sections/useMenuButton';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { KEEPS_WRITING } from '@/utils/composer-caret-keep';
import { sweepDecideWords, sweepReadWords } from '../../../../src/core/org/thread-sweep';
import { landOn } from './light-bar-land';
import { requestWords, waitsByRequest, whereIn, type Where } from './light-where';
import { listBarOf } from './thread-focus';
import { BAR_LINE_ON } from './thread-list-bar-model';
import type { LightBar } from './useLightBar';

type Said = Pick<Where, 'thread' | 'name' | 'request'>;
const same = (a: Said | null, b: Said | null): boolean => a === b || (!!a && !!b && a.thread === b.thread && a.name === b.name && a.request === b.request);

/** `look` and `land` stay the same ones, so a press in the list draws nothing here (tests/web/threads-pane-press-draws.test.ts). */
export const LightWhere = memo(function LightWhere({ look, land }: Pick<LightBar, 'look' | 'land'>) {
  const card = useRef<HTMLElement | null>(null), list = useRef<HTMLElement | null>(null), last = useRef<Said | null>(null);
  const [said, setSaid] = useState<Said | null>(null), kept = useRef<Said>({ thread: '', name: '\u00a0', request: '\u00a0' });
  const anchor = useRef<HTMLSpanElement>(null), button = useLeanCallback(() => anchor.current?.querySelector<HTMLButtonElement>('button') ?? null, []);
  const { menu, buttonProps, close } = useMenuButton(button), opened = useRef(false);
  opened.current = !!menu;
  useEffect(() => {
    look.current = (root, landed, column) => {
      // While its menu is open it says what the menu is of.
      if (root && opened.current) return;
      let at = root ? whereIn(root, column) : null;
      // The answer a press just landed on, near the list's end, stands on another card than the one at the top: that one is not where the reader is.
      if (at && landed && landed !== at.card) at = null;
      card.current = at?.card ?? null;
      list.current = root;
      if (root) listBarOf(root)?.toggleAttribute(BAR_LINE_ON, !!at);
      const next = at && { thread: at.thread, name: at.name, request: at.request };
      if (same(last.current, next)) return;
      last.current = next;
      setSaid(next);
    };
    return () => { look.current = null; if (list.current) listBarOf(list.current)?.removeAttribute(BAR_LINE_ON); };
  }, [look]);

  const items = (): ContextMenuItem[] => {
    const at = card.current, root = list.current;
    if (!at?.isConnected || !root) return [];
    const top = () => {
      landOn(root, { id: at.dataset.threadId ?? '', find: () => (at.isConnected ? at : null), landed: () => {}, end: () => {} });
      // The pressed key goes with the line: the focus goes on from the name the press landed on.
      at.querySelector<HTMLElement>('.thread-light-name [tabindex], .light-from-name button')?.focus({ preventScroll: true });
    };
    return [
      { key: 'top', label: 'Top of this card', onSelect: top },
      ...waitsByRequest(at).map(({ request, count, first, kind }, i) => {
        const name = (request && requestWords(request)) || (kind === 'decide' ? 'The question' : 'A message');
        const waits = [count.decide ? sweepDecideWords(count.decide) : '', count.read ? sweepReadWords(count.read) : ''].filter(Boolean).join(' \u00b7 ');
        return { key: `${i}`, label: <span className="thread-light-where-row"><span className="thread-light-where-card">{name}</span> <small>{waits}</small></span>, onSelect: () => land(at, first, kind) };
      }),
    ];
  };
  // On scroll only its words change, never what is in it: a node that comes or goes in the bar makes the browser evaluate the page's `:has()` rules again, over many elements each time.
  const was = kept.current, shown: Said = said ? { ...said, request: said.request ?? was.request } : was, full = [shown.name, said?.request].filter(Boolean).join(' \u00b7 ');
  kept.current = shown;
  return (
    <span className="thread-light-where" data-testid="thread-light-where" {...(said ? { 'data-on': '' } : {})}>
      {/* As wide as the key, so the menu opens under it and not at the end of the seat. */}
      <span ref={anchor} className="thread-light-where-key">
        <button type="button" className="btn btn-sm btn-ghost" title={full} aria-label={`${full}: what waits for you in this card`} {...KEEPS_WRITING} {...buttonProps}>
          <span className="thread-light-where-name">{shown.name}</span>
          <span className="thread-light-where-request" data-none={said?.request ? undefined : ''}>{shown.request}</span>
          <MenuCaret />
        </button>
      </span>
      {menu && <ContextMenu point={menu} anchorRef={anchor} ariaLabel="What waits for you in this card" testId="thread-light-where-menu" returnFocus={button()} highlightFirst={menu.keys} onClose={close} items={items()} />}
    </span>
  );
});
