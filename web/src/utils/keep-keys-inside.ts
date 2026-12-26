import { MODAL_PANEL, scrollKeyToBody } from '@/utils/dialog-tab';

/**
 * Whether a key was pressed in a dialog's panel or on one. Asked of the pressed element, never of
 * the block that keeps the keys: a dialog drawn through a portal is no DOM child of the block
 * around it in React (a project's scripts dialog under the header's menus), yet its keys pass it.
 */
function inDialog(pressed: EventTarget | null | undefined): boolean {
  const at = pressed as Element | null | undefined;
  return !!at && typeof at.closest === 'function' && !!at.closest(MODAL_PANEL);
}

/**
 * A block that answers inside a list (a task's Action needed: its answer box, its buttons, its
 * agent words) keeps its key presses off the row and the list's own keys, but never Escape.
 *
 * Escape belongs to what a press inside opened over the page: a path in the block's words opens
 * the file viewer, which hears Escape on `window` (FileViewer.tsx). A block that stopped every key
 * kept that Escape from it, and the viewer stayed open (2026-11-20, nightly agent-status-source:
 * a file opened from a row's ask did not close on Escape). Guard:
 * tests/web/keep-keys-inside-guard.test.ts.
 *
 * The same holds for a dialog or a field inside an overlay: typing there must not reach the page's
 * shortcuts or a row's drag sensor, yet Escape goes on to the overlay's close (useModalOverlay,
 * useOverlayLayer), so an overlay's file holds no Escape test of its own.
 *
 * Nor a Tab pressed in a dialog: the dialog's hook keeps Tab inside from a listener on the
 * document (useModalOverlay), which a stopped Tab never reached (2026-12-26, measured in the
 * transfer dialog, whose overlay keeps its keys this way: of 30 Tabs and 10 Shift+Tabs, 3 landed
 * on the page behind in Chromium and 4 in WebKit, the first at the 11th and the 10th press).
 * Elsewhere (a row's block, a field in a menu) Tab stays stopped, as every other key.
 *
 * The stop also keeps the key from the dialog hooks' listeners on the document. A scroll key sent
 * to a dialog's own panel (the focus is there as the dialog opens) is handed to the panel's body
 * here, before the stop: without it the commit dialog, the transfer dialog and a director's memory
 * panel, which keep their keys this way, would not scroll by key until a click.
 */
export function keepKeysInside(e: { key: string; stopPropagation(): void; target?: EventTarget | null; nativeEvent?: KeyboardEvent }): void {
  if (e.key === 'Escape') return;
  if (e.key === 'Tab' && inDialog(e.target)) return;
  const at = e.target as HTMLElement | null | undefined;
  if (e.nativeEvent && at && typeof at.matches === 'function' && at.matches(MODAL_PANEL)) scrollKeyToBody(at, e.nativeEvent);
  e.stopPropagation();
}
