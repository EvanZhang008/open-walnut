/**
 * A modal panel's keyboard contract (the notification panel, N5): on open,
 * focus moves into the panel (the panel itself, so the next Tab reaches its
 * first control: the header, then the rail, then the section); Tab
 * and Shift+Tab stay inside while it is open; on close, focus goes back to
 * whatever had it before (the bell). Another layer that owns focus (a reader
 * portal) is left alone: the trap acts only while focus is in the panel or lost.
 */
import { useEffect, useRef } from 'react';
import { focusStopFrom } from '@/utils/focus-walk';

/**
 * Every control the browser puts in the Tab order. The trap moves focus on every Tab (below), so a
 * kind left out here can never be reached by keyboard inside a dialog: a fold's native `<summary>`
 * was (2026-12-11 design review: What it reads and Memory & instructions could not open a layer).
 * A summary is a stop only as its details' first summary, as the browser has it.
 */
const FOCUSABLE = [
  'a[href]', 'area[href]', 'button:not([disabled])', 'input:not([disabled]):not([type="hidden"])', 'select:not([disabled])',
  'textarea:not([disabled])', 'iframe', 'audio[controls]', 'video[controls]', '[contenteditable]:not([contenteditable="false"])',
  'details > summary:first-of-type', '[tabindex]',
].join(', ');

/**
 * Inside a closed fold, past its summary: not reachable. Chromium hides a closed details' body with
 * content-visibility, which still gives it boxes (getClientRects), and a focus() there does nothing,
 * so the trap stood still on the fold's summary (2026-12-11: Tab never left the first fold).
 */
function inClosedFold(el: HTMLElement): boolean {
  for (let d = el.closest('details:not([open])'); d; d = d.parentElement?.closest('details:not([open])') ?? null) {
    const summary = d.querySelector(':scope > summary');
    if (!summary || !summary.contains(el)) return true;
  }
  return false;
}

/** The panel's Tab stops in DOM order, visible ones only (`selector`: what counts as one). */
export function tabStops(root: ParentNode, selector = FOCUSABLE): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(selector))
    .filter((el) => el.tabIndex >= 0 && !el.closest('fieldset:disabled') && !inClosedFold(el)
      && el.getClientRects().length > 0 && !el.closest('[inert], [aria-hidden="true"]'));
}

/**
 * Where a Tab from `current` goes: the next (or previous) stop, wrapping at
 * the ends. The trap moves focus on EVERY Tab, not only at the ends: WebKit
 * (the Mac app) skips buttons in its own Tab order unless they carry an
 * explicit tabindex, so leaving the middle to the browser jumped over the
 * rail (C25) without adding tabIndex to every button.
 */
export function nextTabStop(stops: readonly HTMLElement[], current: Element | null, back: boolean): HTMLElement | null {
  if (!stops.length) return null;
  const i = stops.indexOf(current as HTMLElement);
  if (i < 0) {
    // Focus on something that is not a stop (the panel itself): the first stop after it in DOM order.
    const after = current ? stops.find((s) => current.compareDocumentPosition(s) & Node.DOCUMENT_POSITION_FOLLOWING) : undefined;
    if (!back) return after ?? stops[0];
    const idx = after ? stops.indexOf(after) : stops.length;
    return stops[(idx - 1 + stops.length) % stops.length];
  }
  return stops[(i + (back ? -1 : 1) + stops.length) % stops.length];
}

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
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Tab' || e.defaultPrevented || e.ctrlKey || e.metaKey) return;
      const active = document.activeElement;
      const inside = !!active && panel.contains(active);
      // Focus in another layer (a reader over the panel): not ours to move.
      if (!inside && active && active !== document.body) return;
      const stops = tabStops(panel);
      const target = nextTabStop(stops, inside ? active : null, e.shiftKey);
      // From that stop on, the one walk: a stop that cannot take the focus is passed over.
      if (target) { e.preventDefault(); focusStopFrom(stops, stops.indexOf(target), e.shiftKey); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      for (const t of timers) clearTimeout(t);
      panel.removeEventListener('focusout', onFocusOut);
      document.removeEventListener('keydown', onKey, true);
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
