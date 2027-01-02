/**
 * useOverlayLayer: one stack of open popovers (Filter, Display, their flyouts
 * and chip menus) with a single Escape and outside-press policy (spec G36).
 *
 *  - Escape closes ONLY the topmost layer. The listener sits on `window` in the
 *    capture phase and is installed when this module is evaluated, i.e. before
 *    any component mounts, so the home page's own Escape handlers (task
 *    deselect in MainPage, multi-select, draft, detail; all bubble-phase or
 *    registered later) never see a key a layer took. preventDefault runs
 *    before stopImmediatePropagation: the beep guard folds its bookkeeping
 *    into the stop methods (see useModalOverlay).
 *  - A pointerdown outside a layer (and outside its exempt child portals)
 *    closes it, walking from the top down until a layer contains the target.
 *    The click that follows such a closing press is swallowed once (capture
 *    phase), so closing a popover by pressing a task row does not also open
 *    that task. A short timeout clears the flag when no click follows.
 *  - Tab and Shift-Tab cycle inside the topmost layer (its first ref): focus
 *    never escapes to the page behind an open popover (F09). Focus moves are
 *    programmatic, so WebKit, which skips plain buttons on Tab, reaches every
 *    value too.
 */
import { useEffect, useRef, type RefObject } from 'react';
import { escapeWasConsumedByOthers } from '@/utils/escape-beep-guard';
import { focusStopFrom } from '@/utils/focus-walk';
import { jumpTo } from './scroll-jump';
import { isImeKey } from '@/utils/ime-key';

export type OverlayCloseReason = 'escape' | 'outside';

export interface OverlayLayerOptions {
  open: boolean;
  onClose(reason: OverlayCloseReason): void;
  /** Elements that count as "inside" (the popover, its trigger button). */
  refs: readonly RefObject<HTMLElement | null>[];
  /** Selectors of child portals that count as inside (e.g. `.fb-values-flyout`). */
  exemptSelectors?: readonly string[];
  /** Default true. A function is asked when the key is pressed (a field that owns its own Escape).
   *  `'if-unclaimed'` lets the page go first: the layer takes the Escape only once it has travelled
   *  the whole page with no handler claiming it (a text field that uses Escape only while its own
   *  list is open: the composer's @, / and recall lists). */
  closeOnEscape?: boolean | (() => boolean | 'if-unclaimed');
  /** Default true. False blocks outside dismissal of this layer and every layer below it. */
  closeOnOutside?: boolean;
  /** Runs before closing on Escape; return true to consume the key without closing (e.g. clear a search box). */
  onEscape?(e: KeyboardEvent): boolean;
  /** Default true: Tab cycles inside the layer's first ref. */
  trapFocus?: boolean;
  /** With the focus on none of its stops yet, Tab takes the first one from this element on (Shift+Tab the one before it): what the layer opened at. None: its first stop. */
  tabFrom?(): Element | null;
  /** The click after a press that closed this layer goes through (a light confirm, where the
   *  press outside means "do that instead"). Default false: it is swallowed. */
  passOutsideClick?: boolean;
  /** A surface that shows beside the user's work rather than over it (the selection's quote bar):
   *  Escape and the stack are still the layer's, but the page's own shortcuts (Cmd+digit, undo,
   *  single keys) keep working while it is up, so hasOpenOverlayLayer() leaves it out. Default false. */
  passive?: boolean;
}

interface Layer {
  id: number;
  opts: { current: OverlayLayerOptions };
}

const stack: Layer[] = [];
/** One counter for layers AND dialogs (useModalOverlay), so "which opened last" has one answer. */
let nextId = 1;
/** Open dialogs, by the order they opened in (useModalOverlay registers each). */
const modals = new Set<number>();

/**
 * A dialog (useModalOverlay) took its place in the same order as the layers: while a dialog that
 * opened AFTER the topmost layer is up, Escape and Tab are the dialog's, so one Escape closes the
 * dialog on top and never the popover left open under it. Returns its removal.
 */
export function registerModalOrder(): () => void {
  const id = nextId++;
  modals.add(id);
  return () => { modals.delete(id); };
}

/** True when a dialog opened after the topmost layer: the keyboard belongs to that dialog. */
function dialogAboveTop(): boolean {
  const top = stack[stack.length - 1];
  if (!top) return false;
  for (const id of modals) if (id > top.id) return true;
  return false;
}
let swallowClick = false;
let swallowTimer: ReturnType<typeof setTimeout> | null = null;
const SWALLOW_MS = 1000;

/** True while an overlay layer that holds the keyboard is open (a passive one does not): the page's
 *  shortcuts and other Escape handlers check it. `besides`: one that holds this element is not counted. */
export function hasOpenOverlayLayer(besides?: Element): boolean {
  return stack.some((layer) => layer.opts.current.passive !== true && !(besides && contains(layer, besides)));
}

/** Test hook: the number of open layers. */
export function overlayLayerDepth(): number {
  return stack.length;
}

function contains(layer: Layer, target: EventTarget | null, path: readonly EventTarget[] = []): boolean {
  const { refs, exemptSelectors } = layer.opts.current;
  // The event's composed path first: it holds the layer even when the press landed in a shadow
  // root, or on a node a render detached before this check ran (contains() says no to both).
  for (const ref of refs) if (ref.current && path.includes(ref.current)) return true;
  // Duck-typed (not instanceof Node) so the stack logic is unit-testable without a DOM.
  const node = target as (Node & { closest?: Element['closest'] }) | null;
  if (!node || typeof node.nodeType !== 'number') return false;
  for (const ref of refs) if (ref.current && ref.current.contains(node)) return true;
  const el: Pick<Element, 'closest'> | null = typeof node.closest === 'function'
    ? (node as unknown as Element)
    : node.parentElement;
  if (el && exemptSelectors) {
    for (const sel of exemptSelectors) if (el.closest(sel)) return true;
  }
  return false;
}

function armSwallow(): void {
  swallowClick = true;
  if (swallowTimer) clearTimeout(swallowTimer);
  swallowTimer = setTimeout(() => { swallowClick = false; swallowTimer = null; }, SWALLOW_MS);
}

const FOCUSABLE = 'button, input, textarea, select, a[href], [tabindex]';

/** Tab stops inside a popover, in DOM order (visible, enabled, tabIndex >= 0). */
function overlayTabStops(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => {
    if (el.tabIndex < 0 || (el as HTMLButtonElement).disabled) return false;
    if (el.closest('[hidden], [inert]')) return false;
    return el.getClientRects().length > 0;
  });
}

/**
 * Moves the focus to the next of `stops` (the one before, with `back`), round the ends, and returns
 * the element that holds the focus then; null when none of them can take it. A stop that cannot
 * take the focus is passed over (utils/focus-walk.ts). One in full sight where it stands is not scrolled to: "nearest" counts a
 * key pinned at the top as covered by the room kept for what is pinned there, and moved the words under it at every Tab.
 */
function walkStops(stops: HTMLElement[], back: boolean, start: Element | null = null): Element | null {
  const at = stops.indexOf((typeof document !== 'undefined' ? document.activeElement : null) as HTMLElement);
  // From outside the list (the layer's trigger): Tab takes the first stop from `start` on, Shift+Tab the one before it (none: the first, the last).
  const first = start ? Math.max(0, stops.findIndex((s) => start.contains(s) || !!(start.compareDocumentPosition(s) & Node.DOCUMENT_POSITION_FOLLOWING))) : 0;
  const from = at < 0 ? (back ? first - 1 : first) : (back ? at - 1 : at + 1);
  const held = focusStopFrom(stops, from, back, { preventScroll: true }) as HTMLElement | null;
  if (held && !inFullSight(held)) jumpTo(held, { block: 'nearest' });
  return held;
}

/** Nothing covers or cuts `el` where it stands, at the middle of each of its sides; one that is pinned there: at its middle. */
function inFullSight(el: HTMLElement): boolean {
  if (typeof document.elementFromPoint !== 'function' || typeof el.getBoundingClientRect !== 'function') return false;
  const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
  if (r.width < 4 || r.height < 4) return false;
  const shows = (px: number, py: number) => { const hit = document.elementFromPoint(px, py); return !!hit && el.contains(hit); };
  if (!shows(x, y)) return false;
  // Pinned in the box that scrolls it, no scroll shows more of it.
  for (let up: Element | null = el; up; up = up.parentElement) {
    const { position, overflowY } = getComputedStyle(up);
    if (position === 'sticky') return true;
    if (overflowY === 'auto' || overflowY === 'scroll') break;
  }
  return shows(x, r.top + 1) && shows(x, r.bottom - 1) && shows(r.left + 1, y) && shows(r.right - 1, y);
}

/** The Tab walk of a layer whose keys a component handles itself (the plugin dialog): the same walk, on `root`. */
export function moveOverlayFocus(root: HTMLElement, back: boolean): Element | null {
  return walkStops(overlayTabStops(root), back);
}

function cycleTab(e: KeyboardEvent): void {
  // The topmost layer that traps: a hover card on top (trapFocus false) leaves the flyout under it trapping.
  let top: Layer | undefined;
  for (let i = stack.length - 1; i >= 0 && !top; i -= 1) if (stack[i].opts.current.trapFocus !== false) top = stack[i];
  if (!top) return;
  const root = top.opts.current.refs[0]?.current;
  if (!root || typeof root.querySelectorAll !== 'function') return;
  const stops = overlayTabStops(root);
  // A layer that lists no stop is not a trap: Tab stays the page's. One whose stops all refuse still holds Tab.
  if (stops.length === 0) return;
  e.preventDefault();
  walkStops(stops, e.shiftKey, top.opts.current.tabFrom?.() ?? null);
}

function onKeyDownCapture(e: KeyboardEvent): void {
  if (dialogAboveTop()) return;
  if (e.key === 'Tab' && !isImeKey(e) && !e.altKey && !e.ctrlKey && !e.metaKey && stack.length > 0) {
    cycleTab(e);
    return;
  }
  // isImeKey: WebKit's Escape that cancels an IME candidate has isComposing false, keyCode 229.
  if (e.key !== 'Escape' || isImeKey(e) || stack.length === 0) return;
  const top = stack[stack.length - 1];
  const opts = top.opts.current;
  const closeOnEscape = typeof opts.closeOnEscape === 'function' ? opts.closeOnEscape() : opts.closeOnEscape;
  if (closeOnEscape === false) return;
  if (closeOnEscape === 'if-unclaimed') { deferredEscape = { event: new WeakRef(e), layerId: top.id }; return; }
  e.preventDefault();
  e.stopImmediatePropagation();
  if (opts.onEscape?.(e)) return;
  opts.onClose('escape');
}

/** An Escape the topmost layer let the page have first (`closeOnEscape: 'if-unclaimed'`). Held weakly: one the
 *  page stops never comes back here, and the event holds the element it was pressed in. */
let deferredEscape: { event: WeakRef<KeyboardEvent>; layerId: number } | null = null;

/** The deferred Escape came up through the page's elements (React's handlers are all below the
 *  document). Unclaimed, it is the layer's, before what lies under the layer hears of it: a full
 *  screen window, a dialog or a drawer listens on the document or the window, and took it first
 *  while this listened on the window, so one Escape closed the window with the card open over it. */
function onKeyDownBubble(e: KeyboardEvent): void {
  const deferred = deferredEscape;
  if (!deferred || deferred.event.deref() !== e) return;
  deferredEscape = null;
  // Stopping propagation claims a key too, and such an event never reaches this listener.
  if (escapeWasConsumedByOthers(e)) return;
  const top = stack[stack.length - 1];
  if (!top || top.id !== deferred.layerId) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (top.opts.current.onEscape?.(e)) return;
  top.opts.current.onClose('escape');
}

/** A press on another popover's trigger opens it: the click goes through, so switching menus takes one click. */
function isPopoverTrigger(target: EventTarget | null): boolean {
  const node = target as (Node & { closest?: Element['closest'] }) | null;
  const el = node && typeof node.closest === 'function' ? (node as unknown as Element) : (node?.parentElement ?? null);
  return !!el?.closest?.('[aria-haspopup]:not([aria-haspopup=false])');
}

function onPointerDownCapture(e: PointerEvent): void {
  // A dialog opened over the popover owns the pointer too: pressing in it never closes the popover under it.
  if (stack.length === 0 || dialogAboveTop()) return;
  // A press on a dialog's resize edge (DialogResizeEdges.tsx) belongs to that dialog: it is never an
  // outside press, for the dialog or for a popover open in it.
  if ((e.target as Element | null)?.closest?.('[data-dialog-resize-edge]')) return;
  const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
  let swallow = false;
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const layer = stack[i];
    if (contains(layer, e.target, path) || layer.opts.current.closeOnOutside === false) break;
    // Only a primary press is followed by a click to swallow: a right press (it opens another menu)
    // makes no click, and arming would eat the first click in the menu it opened.
    if (layer.opts.current.passOutsideClick !== true && (e.button ?? 0) === 0) swallow = true;
    layer.opts.current.onClose('outside');
  }
  if (swallow && !isPopoverTrigger(e.target)) armSwallow();
}

function onClickCapture(e: MouseEvent): void {
  if (!swallowClick) return;
  swallowClick = false;
  if (swallowTimer) { clearTimeout(swallowTimer); swallowTimer = null; }
  e.preventDefault();
  e.stopImmediatePropagation();
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('keydown', onKeyDownCapture, true);
  window.addEventListener('pointerdown', onPointerDownCapture, true);
  window.addEventListener('click', onClickCapture, true);
}
// At module load too: the first of the document's own listeners, before any a component adds.
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') document.addEventListener('keydown', onKeyDownBubble);

/** Push a layer on the stack; returns its removal. The hook below is the usual entry. */
export function registerOverlayLayer(opts: { current: OverlayLayerOptions }): () => void {
  const layer: Layer = { id: nextId++, opts };
  stack.push(layer);
  return () => {
    const i = stack.findIndex((l) => l.id === layer.id);
    if (i >= 0) stack.splice(i, 1);
  };
}

/** The page's listeners, exported for unit tests (they are installed at module load in a browser). */
export const overlayLayerHandlers = {
  keydown: onKeyDownCapture,
  keydownBubble: onKeyDownBubble,
  pointerdown: onPointerDownCapture,
  click: onClickCapture,
};

/** Register a popover as an overlay layer while `open` is true. */
export function useOverlayLayer(options: OverlayLayerOptions): void {
  const opts = useRef(options);
  opts.current = options;
  const { open } = options;
  useEffect(() => {
    if (!open) return;
    return registerOverlayLayer(opts);
  }, [open]);
}
