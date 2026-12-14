/**
 * How a row that fits itself to its width last settled, kept per thing fitted, so one drawn again
 * (a node of the Org page visited again, a column reopened) starts as it was left and is not
 * measured inside the commit that draws it. One store for every such row: a composer's controls
 * row (ComposerControlsBar.tsx) and any other whose fit reads the page (a header's tool row).
 *
 * A first measure in a layout effect laid the whole page out inside that commit, before the
 * frame's own layout: 2026-12-11, the Org page's CEO node, a forced layout of 9,304 boxes (1.4 s
 * of a traced 6 s click) for the chat composer's row alone, on every visit.
 *
 * A row uses it through `useKeptFit(key)`:
 *   1. as it mounts, `was`: with a kept fit it starts from its shape, and `takeKeptStart()` says
 *      its mount measure is skipped;
 *   2. its resize observer's first delivery (after the frame's layout, so the read costs nothing):
 *      `standsAt(readWidth)` says the kept fit stands at the width the row is drawn at, else it
 *      measures on the next frame, as any resize does;
 *   3. after a measure that left its shape as it was, and after each commit that stands as
 *      measured, `keep` with a copy of what it decided, the markup it measured and the width it
 *      fitted. A measure that changes the shape is kept by the commit that draws the change.
 * A kept value that is not confirmed in the observer's first delivery is confirmed by
 * `checkKept` (the header's tool row, a panel's heights and width tier, a composer's box): one
 * step, once the frame has laid the page out (after-layout.ts).
 *
 * A fit is kept with the window it was decided in: after the window's width or pixel ratio changed
 * (a resize, fullscreen, zoom, another display) it is one for another window and is not used (the
 * row is measured as a first draw is). Used, a panel drawn again showed its composer's old height
 * for a frame, then its transcript's end moved once or twice more. A change of height alone (a
 * phone's toolbar, docked devtools) keeps them: a fit depends on the width (a row whose layout
 * changes with the window's height, the phone layout of a short touch window, has it in its key).
 * The width is in the fit, not its key: a row does not know its width as it mounts without the
 * very read this saves. The page is in the key (Home, kept mounted, or the page on show): the same
 * session's row on Home and on the Org page is drawn at two widths.
 */
import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { RouteShownSignalContext } from '@/contexts/RouteShownContext';
import { afterLayout } from '@/utils/after-layout';

export interface KeptFit<Shape> {
  /** What the fit decided (what folded, what overflowed, the widths it measured): the row's own. */
  shape: Shape;
  /** The row's markup when it settled: a row drawn the same need not be measured again. */
  drawnAs: string;
  /** The border-box width it was fitted to. */
  width: number;
}

/** Fits kept: a page's fitted rows and some to spare. */
const MAX_KEPT = 128;
/** Fits kept of one kind (keptFitKey's first part): a kind every composer or panel keeps as it
 *  leaves (a composer's text box, a panel's heights) makes room among its own, never pushes out the
 *  rest. */
const MAX_KEPT_OF_KIND = 48;
/** Each fit, with the window count it was kept at. */
const kept = new Map<string, { fit: KeptFit<unknown>; at: number }>();

/** One more for every change of the window's width or pixel ratio, counted off their events. */
let windowCount = 0;
let watching = false;
function watchWindow(): void {
  if (watching || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  watching = true;
  // Read in its resize event, where the viewport is already the new one.
  let width = window.innerWidth;
  window.addEventListener('resize', () => {
    if (window.innerWidth === width) return;
    width = window.innerWidth;
    windowCount++;
  });
  // A query for the ratio the window has now changes once, when the ratio does; then asked anew.
  const ratio = () => {
    if (typeof window.matchMedia !== 'function') return;
    const now = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    now.addEventListener?.('change', () => { windowCount++; ratio(); }, { once: true });
  };
  ratio();
}

const kindOf = (key: string): string => {
  const end = key.indexOf('\u0000');
  return end < 0 ? key : key.slice(0, end);
};

/** What is fitted: its kind of row and what tells one apart (its session, its controls, the layout). */
export function keptFitKey(kind: string, ...parts: Array<string | undefined>): string {
  return [kind, ...parts.map((p) => p ?? '')].join('\u0000');
}

/** The fit a row was left in, if it was, in this window as it is (none from before a resize). */
export function keptFit<Shape>(key: string): KeptFit<Shape> | undefined {
  const entry = kept.get(key);
  return entry && entry.at === windowCount ? entry.fit as KeptFit<Shape> : undefined;
}

/** Keeps a row's settled fit (the newest last; the oldest of its kind leaves past
 *  MAX_KEPT_OF_KIND, then the oldest of all past MAX_KEPT). The caller hands copies: its own maps
 *  go on changing. */
export function keepFit<Shape>(key: string, fit: KeptFit<Shape>): void {
  watchWindow();
  kept.delete(key);
  kept.set(key, { fit, at: windowCount });
  const kind = kindOf(key);
  const ofKind: string[] = [];
  for (const k of kept.keys()) if (kindOf(k) === kind) ofKind.push(k);
  for (let i = 0; i < ofKind.length - MAX_KEPT_OF_KIND; i++) kept.delete(ofKind[i]);
  while (kept.size > MAX_KEPT) {
    const oldest = kept.keys().next().value;
    if (oldest === undefined) break;
    kept.delete(oldest);
  }
}

/** A kept fit drawn at the width it was fitted to: nothing to measure. */
export function fitsWidth(fit: KeptFit<unknown> | undefined, width: number | undefined): boolean {
  return !!fit && width !== undefined && Math.abs(fit.width - width) < 0.5;
}

/** Tests only: nothing kept. */
export function __resetKeptFits(): void {
  kept.clear();
}

export interface KeptFitHandle<Shape> {
  /** The fit this row was left in, read once as it mounted. */
  readonly was: KeptFit<Shape> | undefined;
  /** For the mount's measure: true once, when the row started from a kept fit (under the key it
   *  still has) and is not measured then. */
  takeKeptStart(): boolean;
  /** For the first observer delivery after a kept start: whether the fit stands at the width
   *  `readWidth` reads (only read then). Every other delivery: false, the row measures. */
  standsAt(readWidth: () => number | undefined): boolean;
  /** Ends a kept start without reading the row: its first delivery came while its page was away,
   *  where nothing is read, so the row is measured on the way back; a later delivery measures. */
  dropKeptStart(): void;
  /** Keeps the fit `make` builds (copies), once per change of `state` (what decides the fit: its
   *  markup, its state, its width), of the key or of the window. */
  keep(state: string, make: () => KeptFit<Shape>): void;
  /** The one confirm step of a kept start (takeKeptStart said true): once the frame has laid the
   *  page out (after-layout.ts), `read` checks the kept value against the page as it is and writes
   *  nothing; `write` puts right what it found (undefined: the value stands). The function returned
   *  calls it off (the effect's cleanup). */
  checkKept<T>(read: () => T | undefined, write?: (value: T) => void): () => void;
}

/** One row's use of the store (see the top of this file). `key` is what is fitted (keptFitKey);
 *  the page it is on is added here. The handle keeps one identity. */
export function useKeptFit<Shape>(key: string): KeptFitHandle<Shape> {
  // Only Home's subtree has the signal, and it never changes: reading it draws nothing again.
  const page = useContext(RouteShownSignalContext) === null ? 'page' : 'home';
  const full = `${key}\u0000${page}`;
  const keyRef = useRef(full);
  // As committed: a render React drops leaves the key as it was.
  useLayoutEffect(() => { keyRef.current = full; });
  const [handle] = useState<KeptFitHandle<Shape>>(() => {
    const mountKey = full;
    const was = keptFit<Shape>(full);
    let fresh = !!was;
    let pending = false;
    let fitted = was?.width;
    let last: string | null = null;
    return {
      was,
      takeKeptStart: () => {
        const kept = fresh && keyRef.current === mountKey;
        fresh = false;
        pending = kept;
        return kept;
      },
      standsAt: (readWidth) => {
        if (!pending) return false;
        pending = false;
        return fitted !== undefined && fitsWidth({ shape: null, drawnAs: '', width: fitted }, readWidth());
      },
      dropKeptStart: () => { pending = false; },
      keep: (state, make) => {
        const at = `${keyRef.current}\u0001${state}\u0001${windowCount}`;
        if (last === at) return;
        last = at;
        const fit = make();
        fitted = fit.width;
        keepFit(keyRef.current, fit);
      },
      checkKept<T>(read: () => T | undefined, write?: (value: T) => void) {
        let on = true;
        afterLayout(() => (on ? read() : undefined), write);
        return () => { on = false; };
      },
    };
  });
  return handle;
}
