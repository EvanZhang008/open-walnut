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
