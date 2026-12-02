/**
 * Keeps a WebKit scroller's content layer tiled for good, so it never swaps between one surface
 * and tiles.
 *
 * WebKit on a Mac draws a composited layer as one surface while it is at most 2048 CSS px a side,
 * and as 512 px tiles past that. Each time a layer crosses that size it swaps its platform layer,
 * and the app process keeps the old one, with its surface or its tiles, until it quits: no reload
 * and no page left gives them back. Measured in the system WebKit (graphics-leak round 5,
 * 2026-11-30): a plain scroller whose content goes 1900 -> 2300 px and back ten times leaves 21
 * layers behind after the page is gone, the same toggles all below or all above 2048 leave one; a
 * session column whose history is about 2000 px tall leaves 13 surfaces (71 MB) after eight window
 * resizes. The Mac app's leftover surfaces are those tiles: 1024x1024 device px, and edge tiles as
 * wide as its columns.
 *
 * A session history crosses whenever its content passes 2048 px tall: a new session growing, a
 * column narrowed or widened around that height (the window, a panel opening beside it), a short
 * session shown where a long one was. So on Mac desktop WebKit the history carries KEEP_TILED_ATTR,
 * and globals.css gives it a hidden 2049 px wide line: its content layer is wider than 2048 px
 * from its first frame and stays tiled whatever its height. The history scrolls only up and down
 * (overflow-x hidden), so nobody can scroll to that width; the props' onScroll puts back any
 * sideways scroll a script or a selection drag gives it.
 *
 * The Settings pane is the other such scroller: opening a disclosure (Keep Mac awake on Advanced)
 * or changing pane takes its content past 2048 px and back, so it carries the mark too, with its
 * own hidden line (settings-nav.css). tests/web/webkit-keep-tiled-scrollers.test.ts lists them.
 *
 * Only from the first render: a mark set after the history was drawn swaps its layer once more.
 */
import type { UIEvent } from 'react';
import { isMacDesktopWebKit } from './webkit-engine';

/** The mark that gives a scroller its hidden wide line (globals.css). */
export const KEEP_TILED_ATTR = 'data-keep-tiled';

export interface KeepTiledProps {
  [KEEP_TILED_ATTR]?: '';
  onScroll?: (event: UIEvent<HTMLElement>) => void;
}

/** A marked scroller stays at its left edge: its hidden line is off to the right. */
export function backToLeftEdge(event: Pick<UIEvent<HTMLElement>, 'currentTarget'>): void {
  const box = event.currentTarget;
  if (box.scrollLeft !== 0) box.scrollLeft = 0;
}

/** The scroller's props, rendered with it: the mark and the sideways guard on Mac desktop WebKit,
 *  nothing elsewhere. */
export function keepTiledProps(...engine: Parameters<typeof isMacDesktopWebKit>): KeepTiledProps {
  return isMacDesktopWebKit(...engine) ? { [KEEP_TILED_ATTR]: '', onScroll: backToLeftEdge } : {};
}
