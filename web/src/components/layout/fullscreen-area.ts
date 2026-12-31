/**
 * Where a full screen sheet's area starts: `--fullscreen-left`, written on the boxes that read
 * it (FULLSCREEN_LEFT_READERS), and only while a sheet that reads it is on screen.
 *
 * Until 2026-11-22 the sidebar lagged badly in the Mac app when it opened and closed, and
 * many animations lagged too. Measured in the system WebKit on the page open at the
 * time: ONE write of this variable cost 57 ms on Home and 96 ms on Org. A custom
 * property on the root is inherited by every element, so changing it restyles the whole
 * document. The shell wrote it from a ResizeObserver on every change of the page area: on
 * each frame of the sidebar's slide (a 250 ms slide drew 3 frames), on each frame of a side
 * bar's width drag, and once for every side bar that opened or closed. Nothing read the value
 * unless a sheet was full screen.
 *
 * So the edge is measured and written when a reader asks for it: a sheet retains the area
 * while it shows (`useFullscreenArea`), which writes the current edge before its first paint
 * and keeps it current until the sheet leaves. With no reader a move of the page area costs
 * nothing. A write of a value already there is skipped.
 *
 * It was written on `<html>` until 2026-12-11, so a sheet's first full screen on a page, and
 * its first after each sidebar move, still restyled the whole document once: a 31,797-element
 * style pass in a trace of the heavy Home fixture, 120 to 140 ms of the click's 100 ms first
 * frame in Chromium. It is registered not inherited (fullscreen-tab.css) and written on each
 * box whose own rule reads it, so a write restyles those few boxes alone.
 *
 * Every rule that reads the variable belongs to a component that retains the area, and names
 * one of the reading boxes as its subject: tests/web/layout-animation-guard.test.ts fails on
 * one that does not.
 */
import { useLayoutEffect } from 'react';

export const FULLSCREEN_LEFT_VAR = '--fullscreen-left';

export interface FullscreenArea {
  /**
   * The shell says how to measure the edge. `settle` runs before each measure: it ends a
   * slide of the page under way, whose transform would be measured as the edge and would
   * carry a sheet fixed to the window along. Returns the unbind.
   */
  bind(read: () => number, settle?: () => void): () => void;
  /** The page area moved (sidebar, side bar, window). Free unless a sheet is on screen. */
  moved(): void;
  /**
   * A sheet is drawn: write the edge now and keep it current. Returns the release. `onScreen`
   * false is a sheet kept drawn but hidden while its page is away (useFullscreen's
   * keepAcrossRoutes): it still reads the edge, but nothing on screen is full screen.
   */
  retain(onScreen?: boolean): () => void;
  /** Ends a slide of the page area still going, so its boxes are read where they stay. */
  settle(): void;
  /** A sheet that reads the edge is drawn. */
  inUse(): boolean;
  /** A sheet is full screen on screen now (not only drawn behind an away page). */
  onScreen(): boolean;
  /** Called each time onScreen() changes (the first sheet came, the last one left). Returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
}

/**
 * `write` puts the value on every reading box on screen. A sheet that retains the area is a new
 * box, so a retain always writes; a move writes only an edge that changed.
 */
export function createFullscreenArea(write: (value: string) => void): FullscreenArea {
  let read: (() => number) | null = null;
  let settle: (() => void) | undefined;
  let readers = 0;
  let shown = 0;
  let written: string | null = null;
  const listeners = new Set<() => void>();
  const changed = (): void => { for (const listener of [...listeners]) listener(); };
  const publish = (always: boolean): void => {
    if (!read) return;
    settle?.();
    const value = `${read()}px`;
    if (value === written && !always) return;
    written = value;
    write(value);
  };
  return {
    bind(next, nextSettle) {
      read = next;
      settle = nextSettle;
      if (readers > 0) publish(true);
      return () => { if (read === next) { read = null; settle = undefined; } };
    },
    settle() { settle?.(); },
    moved() { if (readers > 0) publish(false); },
    retain(onScreen = true) {
      readers += 1;
      publish(true);
      if (onScreen && ++shown === 1) changed();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        readers -= 1;
        if (onScreen && --shown === 0) changed();
      };
    },
    inUse: () => readers > 0,
    onScreen: () => shown > 0,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/**
 * The boxes whose own rules read `--fullscreen-left`: each sheet of FULLSCREEN_SHEETS and the
 * backdrops and overlay beside them. Nothing inside them sees it (it is not inherited).
 */
export const FULLSCREEN_LEFT_READERS = [
  '.open-walnut-fullscreen', '.open-walnut-fullscreen-backdrop', '.fv-fullscreen', '.fv-fullscreen-backdrop',
  '.notes-popup-sheet', '.notes-popup-sheet-overlay', '.drawing-workspace[data-fullscreen="true"]',
].join(', ');

export const fullscreenArea = createFullscreenArea((value) => {
  for (const box of document.querySelectorAll<HTMLElement>(FULLSCREEN_LEFT_READERS)) {
    // A box that holds it already is left alone.
    if (box.style.getPropertyValue(FULLSCREEN_LEFT_VAR) !== value) box.style.setProperty(FULLSCREEN_LEFT_VAR, value);
  }
});

/**
 * What each full screen sheet carries while it is full screen, by the file that retains the area.
 * A sheet inside a dialog covers the window, not the dialog's panel, so the dialog's resize edges
 * (components/common/DialogResizeEdges.tsx) step aside while one is there: they would sit on the
 * sheet's own controls (2026-11-25: the drawing dialog's Exit full screen button lay under the top
 * edge and took no click). tests/web/dialog-resize.test.ts fails on a caller of useFullscreenArea
 * missing here.
 */
export const FULLSCREEN_SHEETS: Record<string, string> = {
  'components/drawing/DrawingWorkspace.tsx': '[data-fullscreen="true"]',
  'components/common/FileContentView.tsx': '.fv-fullscreen',
  'hooks/useFullscreen.tsx': '.open-walnut-fullscreen',
  'components/notes/GlobalNotesPopup.tsx': '.notes-popup-sheet',
};
export const FULLSCREEN_SHEET_SELECTOR = Object.values(FULLSCREEN_SHEETS).join(', ');

/**
 * Call from every component whose full screen rule reads `--fullscreen-left`. `boxes` changes
 * when the reading boxes it draws change while it stays active (a backdrop that comes back with
 * its page), so the new ones are written too. `onScreen` false: drawn but hidden behind an away
 * page, so the side bars beside it (full-screen-side-bars.ts) are not covered.
 */
export function useFullscreenArea(active: boolean, boxes?: unknown, onScreen = true): void {
  useLayoutEffect(() => (active ? fullscreenArea.retain(onScreen) : undefined), [active, boxes, onScreen]);
}
