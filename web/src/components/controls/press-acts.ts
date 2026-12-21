/**
 * A key that acts on the press itself, and on a click that no press made.
 *
 * A key in a popup that hangs on a field (the file picker, the mention and command palettes, the
 * notes' bubble menu and command panels, the tag editor) acts on the mouse's press, not on the
 * click that follows it: the press's default, which would move the focus out of the field, is
 * prevented, so the field keeps its caret. Written as a bare `onMouseDown`, such a key heard the
 * press only. Where the keyboard can put the focus on one (the file picker's keys after its path
 * field, the tag editor's suggestions, a command panel's Back key), Enter and Space did nothing,
 * and a click a script makes did nothing anywhere (2026-12-21: 22 keys).
 *
 * So the press acts, as it did, and so does a click with no press behind it (`detail` 0: Enter,
 * Space, `element.click()`). The click a pointer makes after its own press does not act a second
 * time.
 * Guard: tests/web/press-acts-guard.test.ts.
 */
import type { MouseEvent } from 'react';

export interface PressActs<E extends Element> {
  onMouseDown: (e: MouseEvent<E>) => void;
  onClick: (e: MouseEvent<E>) => void;
}

export function pressActs<E extends Element = HTMLElement>(act: (e: MouseEvent<E>) => void): PressActs<E> {
  return {
    onMouseDown: (e) => { e.preventDefault(); act(e); },
    onClick: (e) => { if (e.detail === 0) act(e); },
  };
}

/**
 * Enter or Space pressed with the focus on a key: the key's own press. A key handler of the
 * panel around it (one that takes Enter for the highlighted row) leaves it to the key; taken
 * there, Enter on a panel's Back key picked the highlighted row and never went back.
 */
export function keyIsTheKeysOwn(e: { key: string; target: EventTarget | null }): boolean {
  if (e.key !== 'Enter' && e.key !== ' ') return false;
  const target = e.target as { closest?: (selector: string) => unknown } | null;
  return typeof target?.closest === 'function' && target.closest('button, a[href], [role="button"]') != null;
}
