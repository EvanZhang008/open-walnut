/**
 * TodoSearchBar — search input for the TODO panel.
 * Renders between the project tabs and the filter toolbar.
 */

import { useRef, useEffect, useLayoutEffect, useCallback, useState, startTransition } from 'react';
import { log } from '@/utils/log';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { PhoneSearchLayer } from './PhoneSearchLayer';
import { PhonePullToRefresh } from './PhonePullToRefresh';
import { PhoneQueuedUpdatesPill } from './PhoneQueuedUpdatesPill';
import { homeListScroller } from './phone-row-behavior';
import { pageShortcutBlocked } from '@/utils/page-shortcut';
import { commandLabel, isCommand } from '@/keyboard/shortcut-overrides';
import { SearchField } from '@/components/common/SearchField';
import { dropFocus } from '@/utils/composer-caret-keep';

/** A blur this soon after a keystroke, with no user gesture, was not the user's. */
const TYPING_GUARD_MS = 2000;

function describeElement(el: Element | null): string | null {
  if (!el) return null;
  const classes = [...el.classList].slice(0, 3).join('.');
  const column = el.closest('[data-session-id], [data-draft-id]');
  const owner = column?.getAttribute('data-session-id') ?? column?.getAttribute('data-draft-id');
  return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${classes ? `.${classes}` : ''}${owner ? ` in ${owner}` : ''}`;
}

interface TodoSearchBarProps {
  query: string;
  resetVersion: number;
  onQueryChange: (q: string) => void;
  onClear: () => void;
  isSearching: boolean;
}

export function TodoSearchBar({
  query,
  resetVersion,
  onQueryChange,
  onClear,
  isSearching,
}: TodoSearchBarProps) {
  // Phone (spec 4.7 Search): the box is the door to a full-screen search layer.
  // It also hosts the home list's phone extras: pull to refresh and the
  // queued-updates pill, which sit right under it.
  const phone = usePhoneLayout();
  const [layerOpen, setLayerOpen] = useState(false);
  const openLayer = useCallback((e: React.FocusEvent<HTMLInputElement>) => {
    dropFocus(e.currentTarget);
    log.info('todo-search', 'phone search layer opened');
    setLayerOpen(true);
  }, []);
  const inputRef = useRef<HTMLInputElement>(null);
  const reveal = useCallback(() => {
    requestAnimationFrame(() => inputRef.current?.focus());
  }, []);
  // Keep keystrokes urgent while the parent list update runs as interruptible work.
  const [draftQuery, setDraftQuery] = useState(query);
  const lastResetRef = useRef(resetVersion);
  useLayoutEffect(() => {
    if (lastResetRef.current === resetVersion) return;
    lastResetRef.current = resetVersion;
    setDraftQuery('');
  }, [resetVersion]);
  // Typing guard (2026-09-23: the input lost focus soon after typing began): while the
  // user is typing here, focus taken by code elsewhere (a column mounting, an
  // autofocus) comes back. A pointer press, Tab, Escape or a modifier shortcut is
  // the user moving on, and is never undone. Each restore logs where the focus
  // went, so the thief can be named from the log and fixed at its source.
  const lastTypedAtRef = useRef(0);
  const userMovedFocusRef = useRef(false);
  // One restore per keystroke: a component that keeps grabbing focus must not
  // turn this into a per-frame tug of war (or a log line per frame).
  const restoredAtRef = useRef(-1);
  useEffect(() => {
    const onPointerDown = () => { userMovedFocusRef.current = true; };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, []);

  const updateQuery = useCallback((nextQuery: string) => {
    lastTypedAtRef.current = performance.now();
    userMovedFocusRef.current = false;
    setDraftQuery(nextQuery);
    startTransition(() => onQueryChange(nextQuery));
  }, [onQueryChange]);

  const handleBlur = useCallback((e: React.FocusEvent<HTMLInputElement>) => {
    const sinceTypedMs = Math.round(performance.now() - lastTypedAtRef.current);
    const typedAt = lastTypedAtRef.current;
    const stolen = !userMovedFocusRef.current && sinceTypedMs < TYPING_GUARD_MS && !document.hidden
      && restoredAtRef.current !== typedAt;
    if (!stolen) return;
    const to = describeElement(e.relatedTarget as Element | null);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      const active = document.activeElement;
      // Not steals: the window losing focus (another app), and a click into an
      // iframe (its pointerdown never reaches this document).
      if (!el || !document.hasFocus() || active === el || active?.tagName === 'IFRAME' || userMovedFocusRef.current) return;
      const taker = describeElement(active);
      restoredAtRef.current = typedAt;
      el.focus({ preventScroll: true });
      log.info('todo-search', 'search input focus taken while typing; restored', { to, taker, sinceTypedMs });
    });
  }, []);

  const clear = useCallback(() => {
    setDraftQuery('');
    startTransition(onClear);
  }, [onClear]);

  // Keyboard shortcut: Cmd+K or / to focus
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      // Its own keys first: every other key (an Enter that just sent and redrew a card) must not pay
      // the layout the visibility read below forces (2026-12-02: 45 to 84 ms in WebKit, before the frame).
      const search = isCommand(e, 'task.search');
      // / key alone when no editable element is focused (mod+/ is the shortcuts sheet's), and
      // never while a sheet, an editor or a menu has the reader (utils/page-shortcut.ts).
      if (!search && !(e.key === '/' && !pageShortcutBlocked(e, inputRef.current))) return;
      const main = inputRef.current?.closest('.main-page');
      if (!main?.getClientRects().length) return;
      // Cmd+K (Mac) or Ctrl+K (Windows), or the key the person gave it (keyboard/commands.ts)
      e.preventDefault();
      if (inputRef.current?.closest('[inert]')) window.dispatchEvent(new CustomEvent('sidebar:toggle-todo'));
      reveal();
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [reveal]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Tab' || e.key === 'Escape' || e.metaKey || e.ctrlKey || e.altKey) userMovedFocusRef.current = true;
    if (e.key === 'Escape') {
      clear();
      dropFocus(inputRef.current);
    }
  }, [clear]);

  // One field (SearchField): the magnifier, the words, a busy ring while the server refines, the
  // clear key and the mic. The hit count is not repeated here: the section row under the toolbar
  // shows it. The shortcut (Cmd+K or /) is in the tooltip, not the placeholder, so the words have
  // the room.
  return (
    <div className="todo-search-bar">
      <SearchField small fieldClassName="todo-search-field" data-no-draft="search"
        ref={inputRef}
        type={phone ? 'search' : 'text'}
        enterKeyHint={phone ? 'search' : undefined}
        className="todo-search-input"
        placeholder={phone ? 'Search' : 'Search tasks'}
        title={phone ? undefined : `Search tasks (${commandLabel('task.search') ?? '\u2318K'} or /)`}
        aria-label="Search tasks"
        onFocus={phone ? openLayer : undefined}
        value={draftQuery}
        setText={updateQuery}
        onKeyDown={handleKeyDown}
        onBlur={handleBlur}
        busy={isSearching}
        busyClassName="todo-search-spinner"
        onClear={clear}
        clearLabel="Clear search (Esc)"
        clearClassName="todo-search-clear"
      />
      {phone && (
        <>
          <PhoneSearchLayer open={layerOpen} onClose={() => setLayerOpen(false)} />
          <PhonePullToRefresh enabled={!layerOpen} getScroller={homeListScroller} testId="phone-pull-home" />
          <PhoneQueuedUpdatesPill />
        </>
      )}
    </div>
  );
}
