import { useCallback, useEffect, useReducer, useRef, type RefObject } from 'react';
import { heldQuoteRange } from './pin-highlights';
import { insideAwayHome } from './home-away';

/**
 * Selection guard — shared primitives that keep text selection usable in
 * auto-scrolling / live-updating chat surfaces.
 *
 * Two failure modes this solves:
 * 1. AUTO-SCROLL vs DRAG-SELECT: while the user drags a selection, any
 *    `scrollTop = scrollHeight` write shifts the content under the cursor, so
 *    the browser extends the selection to wherever the mouse now points
 *    (usually the bottom). Scroll paths must pause while a selection gesture
 *    or an active selection intersects their container.
 * 2. innerHTML REPLACEMENT vs SELECTION: streaming markdown blocks re-render
 *    via dangerouslySetInnerHTML on every delta, destroying the DOM nodes the
 *    selection is anchored to. The rendered value must freeze while the
 *    selection lives inside the block, and catch up when it clears.
 */

// ── Module-level pointer tracking (lazy, browser-only) ──
// Tracks whether the primary button is held and where the gesture started, so
// guards can pause auto-scroll for the whole mousedown→mouseup window — before
// the selection is even non-collapsed.
//
// Module-level ON PURPOSE, not per-hook: every chat message block mounts one of
// these hooks, so per-hook listeners would pile hundreds of duplicates onto
// document, and all surfaces must share ONE "is the button held" fact anyway.
// The listeners are installed once and never removed — they live for the
// document lifetime by design (a handful of no-op handlers, not a leak).
let pointerDownTarget: Node | null = null;
let listenersInstalled = false;

function ensurePointerTracking(): void {
  if (listenersInstalled || typeof document === 'undefined') return;
  listenersInstalled = true;
  document.addEventListener('pointerdown', (e) => {
    // Only primary-button gestures latch — and a right/middle press MID-drag
    // (which fires its own pointerdown with button!==0) must not clear the
    // latch, or the guard drops out in the middle of the left-button gesture.
    if (e.button === 0) pointerDownTarget = e.target instanceof Node ? e.target : null;
  }, true);
  const clear = () => { pointerDownTarget = null; };
  document.addEventListener('pointerup', clear, true);
  document.addEventListener('pointercancel', clear, true);
  // Dragging out of the window / cmd-tabbing away can eat the pointerup; a
  // stuck non-null pointerDownTarget would pause auto-scroll forever.
  window.addEventListener('blur', clear);
}

/** True while the primary button is held on a target inside `el`. */
export function pointerSelectingWithin(el: Element | null): boolean {
  ensurePointerTracking();
  return !!el && !!pointerDownTarget && el.contains(pointerDownTarget);
}

/**
 * Attribute a control carries to say: a press here is the user ACTING on their
 * selection, not dismissing it. Honoured by the instant-clear guard in `main.tsx`.
 *
 * The mic is the case this exists for. Someone selects a passage in a reply and
 * reaches for voice input to ask about it — and the press deselected the passage
 * before a single word was recorded (measured 2026-09-10: the selection was 33
 * characters on mousemove and empty immediately after mousedown, pill gone with
 * it). A control that opts out should also avoid taking FOCUS on the press, since
 * focusing a button collapses the document selection in WebKit (Chromium keeps it,
 * and a macOS click does not focus buttons unless Full Keyboard Access is on).
 *
 * Put it on the NARROWEST control that means it (matching is `closest()`, so a
 * container hands the exemption to everything inside it). Kept alive across an
 * unrelated press, a selection is not merely harmless: whatever reads it next —
 * the dictation path anchors the composer to it — would be pointing at a passage
 * the user has moved on from.
 */
export const KEEP_SELECTION_ATTR = 'data-keep-selection';

/** Does this press land inside a control that opts out of the instant clear?
 *
 *  Fails closed without a DOM, like every predicate in this file: the module is
 *  imported by files that also run under node-env vitest, where `Node`/`Element`
 *  are not defined and a bare `instanceof` would throw. */
export function pressKeepsSelection(target: EventTarget | null): boolean {
  if (typeof Node === 'undefined' || typeof Element === 'undefined') return false;
  if (!(target instanceof Node)) return false;
  const el = target instanceof Element ? target : target.parentElement;
  return !!el?.closest(`[${KEEP_SELECTION_ATTR}]`);
}

/** An <input> of one of these types holds no caret: a press on it types nothing. */
const UNTYPED_INPUT_TYPES = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']);

/**
 * Is `el` a place the person types in: a text box, a field that takes typed text, or an
 * editable region? Read from the element's own tag and properties, so it answers without a DOM
 * (node-env tests) like every predicate in this file.
 */
export function isTypingPlace(el: Element | null | undefined): boolean {
  if (!el) return false;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName === 'INPUT') return !UNTYPED_INPUT_TYPES.has(String((el as HTMLInputElement).type ?? '').toLowerCase());
  return (el as HTMLElement).isContentEditable === true;
}

/**
 * Remove the page's selection (a passage picked in a reply, a file, a diff), unless the focus is
 * in a place the person types in. THE way to clear the selection: a `removeAllRanges()` anywhere
 * else is refused by tests/web/selection-release.test.ts.
 *
 * 2026-12-18: in WebKit (the Mac app) the caret of a focused text box is part of the page's one
 * selection. Removing every range took the caret out of the box: the box stayed focused, keys
 * still reached it, and nothing typed entered it until it was clicked again. The mic removed the
 * selection when a recording ended without words (a refused microphone, no sound, an empty or
 * failed transcription), so words typed into the composer after that were lost.
 *
 * With the focus in a typing place there is no passage to give back: the engines this app runs in
 * keep one selection for the page, and it went into the box when the box took the focus.
 *
 * Returns whether the selection was removed.
 */
export function releasePageSelection(
  sel: Pick<Selection, 'removeAllRanges'> | null | undefined = typeof window === 'undefined' ? null : window.getSelection(),
  focused: Element | null | undefined = typeof document === 'undefined' ? null : document.activeElement,
): boolean {
  if (!sel || isTypingPlace(focused)) return false;
  sel.removeAllRanges();
  return true;
}

/** True when a non-collapsed selection intersects `node`. */
export function selectionIntersects(node: Node | null): boolean {
  if (!node || typeof window === 'undefined') return false;
  const sel = window.getSelection();
  // `type` first: Chromium lays the page out before it answers `isCollapsed` when the DOM
  // changed since the last layout (every render after a commit). While a caret or a text box
  // holds the selection (the person typing), `type` answers without that layout; with nothing
  // selected at all, every read pays it. `isCollapsed` still reads a text box's own.
  if (!sel || sel.type !== 'Range' || sel.isCollapsed) return false;
  for (let i = 0; i < sel.rangeCount; i++) {
    try {
      if (sel.getRangeAt(i).intersectsNode(node)) return true;
    } catch { /* detached range */ }
  }
  return false;
}

/**
 * True when the quote pill is HOLDING a passage inside `node` (useHeldPassage):
 * the document selection collapsed because the composer took focus for dictated
 * text, but the reader is still pointing at those words. For the scroll guards
 * below that is a selection in every way that matters — NOT for the streaming
 * freeze, which reads the live selection only, so a reply catches up while the
 * question is being written and the pill re-locates itself over the new DOM.
 */
export function heldPassageIntersects(node: Node | null): boolean {
  if (!node) return false;
  const range = heldQuoteRange();
  if (!range || range.collapsed) return false;
  try {
    return range.intersectsNode(node);
  } catch { return false; }
}

/**
 * Returns a predicate: "should auto-scroll pause right now?" — true while the
 * user is drag-selecting inside the container OR an active selection (or a held
 * passage) intersects it. Selection = user intent to read/copy, same as scrolling up.
 */
export function useSelectionScrollGuard(ref: RefObject<HTMLElement | null>): () => boolean {
  ensurePointerTracking();
  return useCallback(
    () => pointerSelectingWithin(ref.current) || selectionIntersects(ref.current) || heldPassageIntersects(ref.current),
    [ref],
  );
}

/**
 * Keeps the passage the user has SELECTED at the same place on screen while the
 * content around it changes height.
 *
 * Measured in production (2026-09-08), holding a selection inside a streaming
 * reply: at turn end the persisted twin renders ABOVE the frozen streaming copy,
 * so `scrollHeight` jumped 6812 → 7440 while `scrollTop` stayed put and the
 * selected line moved from y=563 to y=1191 — 331px BELOW the bottom edge. The
 * selection survived, the words simply left the screen on their own, and the next
 * scroll then correctly dismissed the quote pill because the passage really was
 * gone. Auto-scroll being paused during a selection is not enough: nobody
 * scrolled, the document grew above the anchor.
 *
 * So: while a selection lives inside `ref`, any DOM change that moves it is
 * answered by adding the same delta to `scrollTop`. Not while the pointer is
 * still down — an in-progress gesture is already protected by pausing the app's
 * own scroll writes, and writing scrollTop under a held button is what makes a
 * drag run away to the bottom (failure mode 1 above).
 */
export function useSelectionAnchoredScroll(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof MutationObserver === 'undefined') return;
    let raf = 0;
    /** Viewport y the selection is being held at, or null when there is none. */
    let anchoredTop: number | null = null;
    /** Which passage `anchoredTop` is for (its boundary points). */
    let anchoredEnds: [Node, number, Node, number] | null = null;

    /** The live selection's range inside `el`, else the pill's held passage there. */
    const passageRange = (): Range | null => {
      if (typeof window === 'undefined') return null;
      const sel = window.getSelection();
      if (sel && sel.type === 'Range' && !sel.isCollapsed) {
        return selectionIntersects(el) ? sel.getRangeAt(sel.rangeCount - 1) : null;
      }
      return heldPassageIntersects(el) ? heldQuoteRange() : null;
    };
    const topOfSelection = (): number | null => {
      const range = passageRange();
      if (!range) return null;
      const r = range.getBoundingClientRect();
      if (!r.width && !r.height) return null;
      return r.top;
    };
    const endsOf = (range: Range | null): [Node, number, Node, number] | null =>
      range ? [range.startContainer, range.startOffset, range.endContainer, range.endOffset] : null;
    // Any selection change, and any scroll the USER made, redefine where the
    // passage is meant to sit. Our own scrollTop write lands here too, which is
    // harmless: it re-reads the position we just restored.
    // Not while Home is away (moved far off the window, home-away.ts): the passage's place on screen
    // says nothing there. A place remembered there would be put back once Home shows by the whole
    // distance Home is moved, and one put back there would move the box that far the other way; the
    // place held from before stays.
    const remember = () => {
      if (insideAwayHome(el)) return;
      anchoredTop = topOfSelection();
      anchoredEnds = endsOf(passageRange());
    };

    const compensate = () => {
      raf = 0;
      if (pointerSelectingWithin(el) || insideAwayHome(el)) return;
      if (anchoredTop === null) { remember(); return; }
      // A different passage than the one remembered: script selected
      // something else (a code block's Copy with no clipboard selects its code)
      // and `selectionchange`, which is dispatched later, has not told us yet.
      // The distance between two passages is not a move of the content.
      const ends = endsOf(passageRange());
      if (!ends || !anchoredEnds || ends.some((v, i) => v !== anchoredEnds![i])) { remember(); return; }
      const now = topOfSelection();
      if (now === null) { anchoredTop = null; return; }
      const delta = Math.round(now - anchoredTop);
      if (delta === 0) return;
      el.scrollTop += delta;
      anchoredTop = topOfSelection() ?? anchoredTop;
    };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(compensate); };

    const mo = new MutationObserver(schedule);
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    document.addEventListener('selectionchange', remember);
    el.addEventListener('scroll', remember, { passive: true });
    remember();
    return () => {
      mo.disconnect();
      cancelAnimationFrame(raf);
      document.removeEventListener('selectionchange', remember);
      el.removeEventListener('scroll', remember);
    };
  }, [ref]);
}

/**
 * Freezes `value` while a selection gesture or active selection is inside the
 * host element, so innerHTML swaps can't destroy the selection's anchor
 * nodes mid-copy. Unfreezes (and catches up to the latest value) as soon as
 * the selection clears or leaves the host.
 *
 * Attach `hostRef` to the element rendering the value.
 *
 * What actually preserves the selection: the component still re-renders on
 * every delta (props change), but it renders the SAME html string, so the host
 * element's children are never replaced. Any refactor that makes the rendered
 * html differ per render (timestamps, changing keys) silently breaks this fix.
 *
 * ⚠️ FREEZING THE STRING IS ONLY HALF OF IT. React 19 writes
 * `domElement.innerHTML` unconditionally whenever the
 * `dangerouslySetInnerHTML` PROP OBJECT identity changed — it does not compare
 * the strings (React 18 did). So a host that passes an inline
 * `{{ __html: frozen }}` literal still replaces every child node on every
 * delta, and the frozen selection dies anyway; that is exactly how this guard
 * silently stopped working after the React 19 upgrade (2026-09-08). Every host
 * must take its prop from `useStableHtml` (`hooks/useStableHtml.ts`), whose
 * doc block carries the evidence.
 *
 * Render-time reads of module pointer state / live DOM selection (and the
 * frozenRef write) are deliberate rule-bends: all idempotent, and a torn or
 * discarded concurrent render costs at most one frame of stale freeze, which
 * the lagging-effect listeners below self-heal. Do NOT "fix" this with
 * state/useSyncExternalStore — subscribing to selectionchange would re-render
 * every chat surface on every drag tick.
 */
export function useSelectionFrozen<T>(value: T): { value: T; hostRef: RefObject<HTMLDivElement | null> } {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const frozenValue = useSelectionFrozenWith(hostRef, value);
  return { value: frozenValue, hostRef };
}

/**
 * Ref-supplied variant of useSelectionFrozen — freezes `value` while a
 * selection gesture or active selection is inside `hostRef`'s element. Used
 * where the host element already has a ref (e.g. the chat scroll container
 * freezing which streaming blocks are hidden, so an absorption can't unmount
 * the DOM the user's selection lives in).
 */
export function useSelectionFrozenWith<T>(hostRef: RefObject<HTMLElement | null>, value: T): T {
  const frozenRef = useRef(value);
  const [, bump] = useReducer((c: number) => c + 1, 0);

  const frozen = pointerSelectingWithin(hostRef.current) || selectionIntersects(hostRef.current);
  if (!frozen) frozenRef.current = value;
  const lagging = frozenRef.current !== value;

  // While lagging behind the live value, watch for the selection to clear so
  // the block can catch up. No polling — selectionchange covers keyboard +
  // programmatic clears; pointerup covers the click-that-collapses case where
  // selectionchange can fire before our render reads the new state. (Ordering
  // note: the module-level `clear` registered first also runs first on
  // pointerup, so unfreeze reads an already-cleared pointerDownTarget.)
  useEffect(() => {
    if (!lagging) return;
    const unfreeze = () => {
      if (!pointerSelectingWithin(hostRef.current) && !selectionIntersects(hostRef.current)) bump();
    };
    document.addEventListener('selectionchange', unfreeze);
    document.addEventListener('pointerup', unfreeze, true);
    // The selection may have cleared in the window between the lagging render
    // and this effect (with no further events coming if the stream ended) —
    // check once now so the block can't freeze forever.
    unfreeze();
    return () => {
      document.removeEventListener('selectionchange', unfreeze);
      document.removeEventListener('pointerup', unfreeze, true);
    };
  }, [lagging, hostRef]);

  return frozenRef.current;
}
