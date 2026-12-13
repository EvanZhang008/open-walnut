/**
 * A page that reads a value from its own URL and then removes it (a reference to open, an item
 * to show, a library to add) holds that value in its components only. Mounting the app again
 * (ui-prefs-remount.ts: the user's prefs arrived after the render) would read the URL a second
 * time and find nothing: 2026-12-12, /open-ref on a browser's first run drew "This reference is
 * not valid" in place of its Open button, because the prefs answered after the page had taken
 * the reference off its address.
 *
 * So the page says it took something, and this document is never mounted again for late prefs
 * (they show on its next load). Every raw history.replaceState in web/src either goes through
 * here or is listed as one that drops nothing a second mount needs
 * (tests/web/url-taken-guard.test.ts). A rewrite through the router (navigate with replace,
 * setSearchParams) is not counted there: one that drops a value only a component holds calls
 * markUrlValueTaken too.
 */
let taken = false;

/** This document read a value from its URL that is no longer there. */
export function markUrlValueTaken(): void { taken = true; }

/** Put `url` in the address bar in place of the one a value was just read from (history.state is kept). */
export function takeFromUrl(url: string): void {
  taken = true;
  window.history.replaceState(window.history.state, '', url);
}

/** Whether a second mount of the app would miss a value its first one read from the URL. */
export function urlValueTaken(): boolean { return taken; }

/** Test hook. */
export function __resetUrlTakenForTests(): void { taken = false; }
