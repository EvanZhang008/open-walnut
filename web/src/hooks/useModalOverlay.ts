import { createContext, useContext, useEffect, useCallback, useRef } from 'react';
import { afterPhoneOverlayBacks } from './usePhoneOverlayHistory';
import { registerModalOrder } from './useOverlayLayer';
import { afterPaint } from '@/utils/after-paint';
import { focusPanel, isTabKey, keepTabInside, MODAL_PANEL, notePress, scrollKeyToBody } from '@/utils/dialog-tab';

/**
 * Ref-counted body scroll lock — multiple overlapping modals
 * won't accidentally restore scrollability when one closes.
 * Exported so non-modal consumers (e.g. useFullscreen) can participate
 * in the same ref-count instead of directly writing body.style.overflow.
 */
let scrollLockCount = 0;
let activeModalCount = 0;
interface ModalCloser {
  current: () => void;
  parent: ModalCloser | null;
  /** The dialog's own panel, once it is known (closeModalOverlays `keep`). */
  panel?: () => HTMLElement | null;
}
const openModalClosers = new Set<ModalCloser>();
export const ModalOverlayOwner = createContext<ModalCloser | null>(null);
function orderedModalClosers(): ModalCloser[] {
  // Child effects mount first; ancestry, not effect order, keeps a nested dialog on top.
  const closers = [...openModalClosers];
  const ordered: ModalCloser[] = [];
  const append = (owner: ModalCloser) => {
    ordered.push(owner);
    for (const child of closers) if (child.parent === owner) append(child);
  };
  for (const closer of closers) if (!closer.parent || !openModalClosers.has(closer.parent)) append(closer);
  return ordered;
}

export function hasActiveModalOverlay(): boolean {
  return activeModalCount > 0;
}

const modalListeners = new Set<() => void>();
/** Told in the task a dialog or a viewer opens or closes in (the card that says voice is on: voice/voice-keys-seen.ts). */
export function subscribeModalOverlays(cb: () => void): () => void {
  modalListeners.add(cb);
  return () => { modalListeners.delete(cb); };
}
/** How many dialogs and viewers are open now. */
export function modalOverlayCount(): number {
  return openModalClosers.size;
}
/**
 * A dialog or a viewer is open over `el` (one that `el` itself stands in does not count; one whose
 * panel is not known yet does). What opens in `el` now would open out of sight, under it.
 */
export function modalCovers(el: Element | null): boolean {
  return [...openModalClosers].some((closer) => !(el && closer.panel?.()?.contains(el)));
}
function tellModalOverlays(): void {
  for (const l of [...modalListeners]) l();
}

/**
 * Close every open modal, newest first: the console is about to show another page
 * (a link opened in a plugin's App, plugins/LinkCaptureHost.tsx), and a modal left
 * open would sit on top of it, as a slot's `onNavigate` closes its own (PluginSlots).
 * A dialog that holds `keep` stays open: what the caller is about to show stands in it (the
 * session of the card that says voice is on, in a dialog of its own: VoiceElsewhereCard.tsx).
 *
 * `afterClose` runs only once every dialog that was asked is closed (whenClosed). A close is a
 * request: a dialog with words that are not saved may stay, or ask first (2026-12-28: the other
 * page was shown anyway, the dialog's page went with its words, and nothing had asked).
 */
export function closeModalOverlays(afterClose: () => void = () => {}, keep?: Element | null): void {
  const asked = orderedModalClosers().reverse().filter((closer) => !(keep && closer.panel?.()?.contains(keep)));
  const closers = [...asked];
  const next = () => {
    const closer = closers.shift();
    if (!closer) { whenClosed(asked, afterClose); return; }
    if (openModalClosers.has(closer)) {
      try { closer.current(); } catch { /* one modal's close must not keep the rest open */ }
    }
    // A lower phone layer must close against the history state the previous back landed on.
    afterPhoneOverlayBacks(next);
  };
  afterPhoneOverlayBacks(next);
}

/**
 * Runs `then` once none of `asked` is open, by the one thing that says a dialog is open: its hook
 * is mounted (openModalClosers). At once when they are all gone already; else when the last of
 * them unmounts, however late (its next render, the end of its exit). One that stays (it declined,
 * or it asks before it drops typed words) holds `then` back, and the person's next press or key
 * ends the wait: what they answer the dialog with never sets off what was asked before it, so
 * they ask again.
 */
function whenClosed(asked: readonly ModalCloser[], then: () => void): void {
  const open = () => asked.some((closer) => openModalClosers.has(closer));
  // After the last back has landed: a route pushed before it is undone by it.
  if (!open()) { afterPhoneOverlayBacks(then); return; }
  const end = () => {
    stop();
    document.removeEventListener('pointerdown', end, true);
    document.removeEventListener('keydown', end, true);
  };
  const stop = subscribeModalOverlays(() => {
    if (open()) return;
    end();
    afterPhoneOverlayBacks(then);
  });
  document.addEventListener('pointerdown', end, true);
  document.addEventListener('keydown', end, true);
}

export function lockScroll() {
  scrollLockCount++;
  if (scrollLockCount === 1) {
    document.body.style.overflow = 'hidden';
  }
}

export function unlockScroll() {
  scrollLockCount = Math.max(0, scrollLockCount - 1);
  if (scrollLockCount === 0) {
    document.body.style.overflow = '';
  }
}

/**
 * Where the keyboard goes when a dialog opens: into the dialog that opened, the newest one on screen
 * that was not there before (`panels`: every visible `[aria-modal="true"]`, in document order;
 * `before`: the ones in the page when this dialog first rendered). Nowhere (null) when that dialog
 * already holds it (its own field took it) or marks no panel. A dialog under it holding the keyboard
 * does not count: a letter opened from the notification panel takes it from the panel.
 *
 * 2026-12-25, the UI audit: the routine form opened with the keyboard still on the key behind it,
 * and a picture opened large left it on the page, where Tab walked the chat under the picture.
 */
export function modalFocusTarget<T extends { contains(other: Element | null): boolean }>(active: Element | null, panels: readonly T[], before: ReadonlySet<unknown>): T | null {
  const opened = openedPanel(panels, before);
  return opened && !(active && opened.contains(active)) ? opened : null;
}

/** The dialog that opened: the newest panel on screen that was not in the page before it. */
export function openedPanel<T>(panels: readonly T[], before: ReadonlySet<unknown>): T | null {
  return panels.filter((p) => !before.has(p)).at(-1) ?? null;
}

/** Every dialog panel on screen, in document order (a page without layout, as the tests' has, hides none). */
function panelsOnScreen(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(MODAL_PANEL))
    .filter((p) => typeof p.getClientRects !== 'function' || p.getClientRects().length > 0);
}

/**
 * Where the keyboard goes when a dialog closes: back to what had it when the dialog opened
 * (`opener`), or nowhere (null) when that is gone or the close put the keyboard somewhere on
 * purpose (a field of the page the close opened).
 */
export function modalFocusBack<T extends { isConnected: boolean }>(active: { isConnected: boolean } | null, body: unknown, opener: T | null): T | null {
  if (!opener || !opener.isConnected || opener === body) return null;
  if (active && active !== body && active.isConnected) return null;
  return opener;
}

/**
 * Shared modal overlay behavior: Escape-to-close + ref-counted body scroll lock, and the keyboard:
 * it goes into the dialog when the dialog opens and back to what had it when the dialog closes
 * (modalFocusTarget, modalFocusBack), and Tab stays in the dialog (keepTabInside in utils/dialog-tab.ts,
 * the walk useDialogFocus has): every Tab goes to the dialog's next stop, round its ends. All of it only for
 * a dialog that marks its panel `aria-modal="true"`: a caller that marked none would keep Escape and
 * the scroll lock alone, so tests/web/modal-keyboard-guard.test.ts fails on one.
 *
 * An overlay MUST stop propagation on Escape. That is what makes nested modals
 * close one at a time, and it is the only thing that keeps the outer Escape
 * handlers from acting on the same keypress — most of them (context menus,
 * useFullscreen, inline editors) check nothing at all, so `preventDefault()` is
 * not a substitute for stopping.
 *
 * preventDefault comes FIRST. The beep guard folds its beep suppression into
 * `stopPropagation` (utils/escape-beep-guard.ts, because a stopped event never
 * reaches the guard's own listener), so stopping first would record the GUARD as
 * the owner of the key and `escapeWasConsumedByOthers` would report that nobody
 * consumed this Escape.
 */
export function useModalOverlay(onClose: () => void) {
  const parent = useContext(ModalOverlayOwner);
  const closeRef = useRef<ModalCloser>({ current: onClose, parent }).current;
  closeRef.current = onClose;
  closeRef.parent = parent;
  // Read while rendering, before this dialog is in the page: what had the keyboard, and the dialogs
  // already open (the one that opens is none of them).
  const atOpen = useRef<{ opener: HTMLElement | null; before: Set<Element> } | null>(null);
  if (!atOpen.current) {
    // What had the keyboard is known by what it can do: a page under test may have no HTMLElement.
    const had = typeof document === 'undefined' ? null : document.activeElement as HTMLElement | null;
    atOpen.current = typeof document === 'undefined' ? { opener: null, before: new Set() } : {
      opener: had && typeof had.focus === 'function' ? had : null,
      before: new Set(Array.from(document.querySelectorAll(MODAL_PANEL))),
    };
  }

  /** The dialog this hook opened: found a turn after it mounts, and again when that node is gone. */
  const ownPanel = useRef<HTMLElement | null>(null);
  closeRef.panel = () => ownPanel.current;

  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    // A child picker may already own this key. Only the newest modal handles the rest.
    if (e.defaultPrevented || orderedModalClosers().at(-1) !== closeRef) return;
    // An Escape that cancels an input method's composition is the IME's, not a close.
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeRef.current();
      return;
    }
    if (!isTabKey(e)) {
      // A scroll key while the panel has the focus (a dialog just opened) goes to its main body.
      if (ownPanel.current?.isConnected) scrollKeyToBody(ownPanel.current, e);
      return;
    }
    // Tab stays in the dialog. 2026-12-25, measured: Tab left the add task form for the page under
    // it at the 12th press (Chromium) and the 6th (WebKit), the routine form at the 22nd and 15th.
    if (!ownPanel.current?.isConnected) ownPanel.current = openedPanel(panelsOnScreen(), atOpen.current?.before ?? new Set());
    const panel = ownPanel.current;
    if (!panel) return;
    // The page and the dialogs under this one: a focus that ended there comes back with the next
    // Tab. A menu or a picker in a portal of its own is neither, and keeps its Tab; so does a
    // dialog that opened after this one without the hook (a drawer with its own keys).
    const before = atOpen.current?.before ?? new Set<Element>();
    const behind = (el: Element): boolean => {
      if (panelsOnScreen().some((other) => other !== panel && !before.has(other) && other.contains(el))) return false;
      return !!document.getElementById('root')?.contains(el) || [...before].some((under) => under.contains(el));
    };
    keepTabInside(panel, e, { behind, scrollers: true });
  }, []);

  useEffect(() => {
    // Once the dialog's first frame is drawn (its portal and its own autofocus are in the page by
    // then): which panel is on screen is read after that frame, where the read lays nothing out
    // again. In a timer before it, the read laid the page out inside the press that opened the
    // dialog (tests/web/background-pass-waits-ratchet.test.ts).
    let closed = false;
    void afterPaint().then(() => {
      if (closed || typeof document === 'undefined') return;
      const panels = panelsOnScreen();
      ownPanel.current = openedPanel(panels, atOpen.current?.before ?? new Set());
      // What opened the dialog may be gone by this frame: a menu's row leaves with its menu, which
      // hands the keyboard to its own key. What holds it now, outside the dialog, gets it back on
      // close (2026-12-25: the raw view, opened from a session's menu, closed with it on nothing).
      const at = atOpen.current;
      const holder = document.activeElement as HTMLElement | null;
      if (at && (!at.opener?.isConnected || at.opener === document.body) && holder && holder !== document.body
        && typeof holder.focus === 'function' && !ownPanel.current?.contains(holder)) at.opener = holder;
      const panel = modalFocusTarget(document.activeElement, panels, atOpen.current?.before ?? new Set());
      if (!panel) return;
      // No ring on a panel the script focused (overlay-family.css). An attribute, not a class: React
      // rewrites className when a class of the panel changes.
      panel.setAttribute('data-modal-focus', '');
      focusPanel(panel);
    });
    return () => {
      closed = true;
      const giveBack = (): void => {
        if (typeof document === 'undefined') return;
        modalFocusBack(document.activeElement, document.body, atOpen.current?.opener ?? null)?.focus({ preventScroll: true });
      };
      giveBack();
      // Once more a turn later: a press on the scrim closes the dialog on mousedown, and the press
      // then leaves the keyboard on the page.
      setTimeout(giveBack, 0);
    };
  }, []);

  useEffect(() => {
    openModalClosers.add(closeRef);
    // One order with the popover layers (useOverlayLayer): a dialog opened over a popover owns Escape.
    const dropOrder = registerModalOrder();
    tellModalOverlays();
    return () => { openModalClosers.delete(closeRef); dropOrder(); tellModalOverlays(); };
  }, []);

  useEffect(() => {
    activeModalCount++;
    // A press in the dialog (notePress): the panel stops being a place a click can focus, so a
    // click on its words leaves the scroll keys with the body that was clicked, and the next Tab
    // goes on from the click.
    const onPress = (e: MouseEvent): void => {
      if (ownPanel.current) notePress(ownPanel.current, e.target);
    };
    document.addEventListener('mousedown', onPress, true);
    document.addEventListener('keydown', handleKeyDown);
    lockScroll();
    return () => {
      document.removeEventListener('mousedown', onPress, true);
      document.removeEventListener('keydown', handleKeyDown);
      activeModalCount--;
      unlockScroll();
    };
  }, [handleKeyDown]);
  return closeRef;
}
