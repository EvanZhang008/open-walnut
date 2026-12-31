/**
 * A full-screen session sheet laid out in the page row (`.main-content-row`), not on the window.
 *
 * 2026-11-29, the Mac app: "Using 2.5 GB of memory · Reload Page" kept showing. The page process
 * owned 2 GB of drawing buffers that no reload gave back. Measured in the system WebKit with the
 * user's layout: while a session sheet was `position: fixed`, each split opened beside its chat
 * (Changed, Drawing) left the chat's old scroll layer, with its tiles (about 62 MB), held by the
 * app process for good (16, 30, 47, 63 surfaces after 1 to 4 cycles). With the same sheet
 * positioned `absolute` against a box in the page, the same cycles left nothing.
 *
 * So while the sheet shows, it is `position: absolute` against the page row: the row is
 * positioned and does not clip, every box between them is made static for that time
 * (`data-sheet-static`: the Home page, its sessions area, which auto-animate makes relative
 * inline, a column that turns relative for a badge), so they neither become its containing block nor clip it, and the
 * row's own place in the window is written on the sheet (`--sheet-host-*`), so its insets give
 * the same box `position: fixed` gave (fullscreen-tab.css). The variables are set on the sheet
 * alone: a write restyles its subtree, never the document (fullscreen-area.ts).
 *
 * The sheet's own mark (`data-sheet-in-host`) is rendered by its component in the same commit as
 * its full-screen class, never set here: one layout with the class but not the mark, as this
 * effect's own measure forces, lays the chat's layers out under a fixed sheet, and the next split
 * leaks them all the same (measured: 17, 39, 62, 85 surfaces after 1 to 4 cycles that way, none
 * with the mark in the render). The rule keys on the mark inside the row; a sheet outside a row
 * (a popout), inside a plugin's box (useFullscreen's fullscreenInPage) or on a phone renders no
 * mark and stays as it was.
 */
import { useLayoutEffect, type RefObject } from 'react';
import { SIDE_BAR_LAYOUT_EVENT } from '@/components/layout/page-side-bar';
import { boxAhead, viewportAhead } from '@/components/layout/boxes-ahead';

export const SHEET_HOST_SELECTOR = '.main-content-row';
/** The mark the component renders on its sheet with the full-screen class (see above). */
export const SHEET_IN_HOST_ATTR = 'data-sheet-in-host';
export const SHEET_STATIC_ATTR = 'data-sheet-static';
const VARS = ['--sheet-host-top', '--sheet-host-right', '--sheet-host-bottom', '--sheet-host-left'] as const;

/** Every box between the sheet and its host: one positioned now, or later (a column with a
 *  jump badge turns relative), would become its containing block and clip it. */
function boxesBetween(sheet: HTMLElement, host: Element): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (let el = sheet.parentElement; el && el !== host; el = el.parentElement) out.push(el);
  return out;
}

function place(sheet: HTMLElement, host: Element): void {
  // Read by the press that opened the sheet, before the commit (boxes-ahead.ts); from the next frame on, now.
  const r = boxAhead(host);
  const { width, height } = viewportAhead();
  const values = [r.top, width - r.right, height - r.bottom, r.left];
  VARS.forEach((name, i) => {
    const v = `${Math.round(values[i])}px`;
    if (sheet.style.getPropertyValue(name) !== v) sheet.style.setProperty(name, v);
  });
}

export function useSheetInHost(sheetRef: RefObject<HTMLElement | null>, shown: boolean): void {
  useLayoutEffect(() => {
    const sheet = sheetRef.current;
    if (!shown || !sheet) return;
    const host = sheet.closest(SHEET_HOST_SELECTOR);
    if (!host) return;
    const released = boxesBetween(sheet, host);
    for (const el of released) el.setAttribute(SHEET_STATIC_ATTR, '');
    place(sheet, host);
    const replace = () => place(sheet, host);
    const ro = new ResizeObserver(replace);
    ro.observe(host);
    window.addEventListener('resize', replace);
    window.addEventListener(SIDE_BAR_LAYOUT_EVENT, replace);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', replace);
      window.removeEventListener(SIDE_BAR_LAYOUT_EVENT, replace);
      for (const name of VARS) sheet.style.removeProperty(name);
      for (const el of released) el.removeAttribute(SHEET_STATIC_ATTR);
    };
  }, [sheetRef, shown]);
}
