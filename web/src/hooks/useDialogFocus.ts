/**
 * A modal panel's keyboard contract (the notification panel, N5): on open,
 * focus moves into the panel (the panel itself, so the next Tab reaches its
 * first control: the header, then the rail, then the section); Tab
 * and Shift+Tab stay inside while it is open; on close, focus goes back to
 * whatever had it before (the bell). Another layer that owns focus (a reader
 * portal) is left alone: the trap acts only while focus is in the panel or lost.
 */
import { useEffect, useRef } from 'react';
import { keepTabInside, MODAL_PANEL, notePress, scrollKeyToBody } from '@/utils/dialog-tab';

// The stops and the walk are the dialogs' one Tab walk now (utils/dialog-tab.ts); their old home
// still names them for the files that read them here.
export { nextTabStop, tabStops } from '@/utils/dialog-tab';

/**
 * The dialog contract on `panel` while it is in the DOM: role=dialog +
 * aria-modal + its label, focus moved in on open, every Tab kept inside, focus
 * back to what had it (the bell) when it goes. The notification panel applies
 * it to its own root.
 * `opener`: where the focus goes back when what had it is gone, as a menu's row is once its menu
 * closes: that menu's own button (a dialog opened from a session's menu, 2026-12-12).
 */
export function useDialogFocus(panel: HTMLElement | null, label: string, opener?: () => HTMLElement | null): void {
  const returnTo = useRef<HTMLElement | null>(null);
  const openerRef = useRef(opener);
  openerRef.current = opener;
  useEffect(() => {
    if (!panel) return;
    const attrs: Array<[string, string]> = [['role', 'dialog'], ['aria-modal', 'true'], ['aria-label', label], ['tabindex', '-1']];
    const before = attrs.map(([k]) => [k, panel.getAttribute(k)] as const);
    for (const [k, v] of attrs) panel.setAttribute(k, v);
    returnTo.current = document.activeElement instanceof HTMLElement && !panel.contains(document.activeElement) ? document.activeElement : null;
    // Focus in, and again over the next frames if it did not stick: the bell re-renders as the
    // card changes owner and a cold page can drop focus to <body> after the first try.
    const pullIn = (): void => {
      const a = document.activeElement;
      if (!panel.isConnected || panel.contains(a)) return;
      if (!a || a === document.body || a === returnTo.current || !a.isConnected) panel.focus({ preventScroll: true });
    };
    pullIn();
    const timers = [50, 150, 400].map((ms) => setTimeout(pullIn, ms));
    // Focus lost from inside (a focused control removed): back to the panel, as a modal does.
    const onFocusOut = (e: FocusEvent): void => {
      if (e.relatedTarget) return;
      setTimeout(() => { if (!document.activeElement || document.activeElement === document.body) pullIn(); }, 0);
    };
    panel.addEventListener('focusout', onFocusOut);
    // A dialog opened over this panel (a letter over the notification panel) owns its own Tab.
    const under = new Set(Array.from(document.querySelectorAll(MODAL_PANEL)));
    const covered = (): boolean => Array.from(document.querySelectorAll<HTMLElement>(MODAL_PANEL))
      .some((other) => !under.has(other) && other !== panel && !panel.contains(other) && !other.contains(panel)
        && (typeof other.getClientRects !== 'function' || other.getClientRects().length > 0));
    const onKey = (e: KeyboardEvent): void => keepTabInside(panel, e, { covered });
    document.addEventListener('keydown', onKey, true);
    // A scroll key while the panel has the focus goes to its main body. After the page's own
    // handlers (no capture): a key one of them took stays theirs.
    const onScrollKey = (e: KeyboardEvent): void => scrollKeyToBody(panel, e, covered);
    document.addEventListener('keydown', onScrollKey);
    // A press in the panel: the next Tab goes on from it when it focused no stop.
    const onPress = (e: MouseEvent): void => notePress(panel, e.target);
    document.addEventListener('mousedown', onPress, true);
    return () => {
      document.removeEventListener('mousedown', onPress, true);
      for (const t of timers) clearTimeout(t);
      panel.removeEventListener('focusout', onFocusOut);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('keydown', onScrollKey);
      for (const [k, v] of before) { if (v === null) panel.removeAttribute(k); else panel.setAttribute(k, v); }
      const had = returnTo.current;
      returnTo.current = null;
      const back = had && had.isConnected && had !== document.body ? had : openerRef.current?.() ?? null;
      // Back to the bell, unless the close moved focus somewhere on purpose (a navigation).
      if (back && back.isConnected && (!document.activeElement || document.activeElement === document.body || panel.contains(document.activeElement))) {
        back.focus({ preventScroll: true });
      }
    };
  }, [panel, label]);
}
