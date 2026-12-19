/**
 * The one walk of a Tab trap. A trap that moves the focus itself (a popover, a dialog, a sheet)
 * lists its stops and focuses one of them. A stop can keep its box and still take no focus: a key
 * hidden by `visibility` (a row's action keys until the row holds the focus or the pointer), the
 * body of a closed fold, a button in a disabled fieldset, a custom element that refuses. focus() on
 * it does nothing, so a trap that picks by index stays before it for good (2026-12-18: measured on
 * the Display menu with one stop hidden, Tab went 0 > 1 > 1 > 1 and Shift+Tab 4 > 3 > 3 > 3).
 * A filter on the list cannot know every such cause; the browser does, so the walk asks it.
 * Guard: tests/web/tab-trap-walk-guard.test.ts.
 */

/**
 * Focuses `stops[from]` (any whole number: it wraps round the ends), and when that stop does not
 * take the focus goes on to the next one (`back`: the one before), at most once round. Returns the
 * element that holds the focus then, or null when no stop took it (the focus is where it was).
 * A stop whose own focus handler hands the focus on counts as taken.
 */
export function focusStopFrom(stops: readonly HTMLElement[], from: number, back: boolean, options?: FocusOptions): Element | null {
  const n = stops.length;
  if (n === 0) return null;
  const hasDocument = typeof document !== 'undefined';
  const active = (): Element | null => (hasDocument ? document.activeElement : null);
  let i = ((from % n) + n) % n;
  for (let tried = 0; tried < n; tried += 1) {
    const stop = stops[i]!;
    const before = active();
    stop.focus(options);
    // Taken, or handed on by the stop's own focus handler: either way the focus moved.
    if (!hasDocument || active() === stop || active() !== before) return hasDocument ? active() : stop;
    i = back ? (i <= 0 ? n - 1 : i - 1) : (i >= n - 1 ? 0 : i + 1);
  }
  return null;
}

/**
 * Whether `el` can take the focus, as far as a read can tell without moving it: it is not disabled
 * or inert, has a box, and is not hidden by `visibility` or by a closed fold. The walk above asks
 * the browser instead; this is for a trap that leaves the middle of its walk to the browser's own
 * Tab, and so has to know where its ends are before the key is handled.
 */
export function canTakeFocus(el: HTMLElement): boolean {
  if (el.matches(':disabled') || el.closest('[inert]')) return false;
  if (el.getClientRects().length === 0) return false;
  if (typeof el.checkVisibility === 'function' && !el.checkVisibility()) return false;
  return typeof getComputedStyle !== 'function' || !/^(?:hidden|collapse)$/.test(getComputedStyle(el).visibility);
}

/**
 * Whether a Tab from `current` (Shift+Tab, with `back`) would leave `stops`: `current` is one of
 * them and no stop past it that way is one the browser's own Tab would take (in the Tab order, and
 * able to take the focus). A trap that only wraps at its ends asks
 * this, never "is it the last of my list": with a hidden stop last in the list, Tab from the stop
 * before it left the dialog (2026-12-18, measured on the task board in Chromium and WebKit: the
 * focus went to <body>; with the first stop hidden, Shift+Tab went to a key of the page under it).
 */
export function atTrapEnd(stops: readonly HTMLElement[], current: Element | null, back: boolean): boolean {
  const at = stops.indexOf(current as HTMLElement);
  if (at < 0) return false;
  const step = back ? -1 : 1;
  for (let i = at + step; i >= 0 && i < stops.length; i += step) {
    const stop = stops[i]!;
    // The browser's own Tab passes by a stop taken out of the order (tabindex -1), whatever the list holds.
    if (stop.tabIndex >= 0 && canTakeFocus(stop)) return false;
  }
  return true;
}
