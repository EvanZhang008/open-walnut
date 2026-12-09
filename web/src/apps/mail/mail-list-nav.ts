/**
 * The keys of a mail list's lines. The arrow keys of the grouped inbox: every line they walk is a
 * group line or a mail row, in document order (which is display order). In a module of its own
 * because both the group line and the mail row answer them, and the group line imports the row.
 */
import type { KeyboardEvent } from 'react';

/** Every line the arrow keys walk, inside the grouped list: group lines, their open rows, then Important's rows. */
const NAV_SELECTOR = '.mail-group-row, .mail-row';

/** Arrow keys between lines of the grouped list. False when the key or the line is not the list's. */
export function moveInGroupedList(event: KeyboardEvent<HTMLElement>): boolean {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return false;
  if (event.target !== event.currentTarget) return false;
  const list = event.currentTarget.closest('.mail-grouped');
  if (!list) return false;
  const rows = [...list.querySelectorAll<HTMLElement>(NAV_SELECTOR)];
  const index = rows.indexOf(event.currentTarget);
  if (index < 0) return false;
  event.preventDefault();
  rows[event.key === 'ArrowUp' ? index - 1 : index + 1]?.focus();
  return true;
}

/** Enter or Space on a row itself, not on a control inside it: what a `<button>` row answered for free. */
export function isRowPress(event: KeyboardEvent<HTMLElement>): boolean {
  return event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ');
}
