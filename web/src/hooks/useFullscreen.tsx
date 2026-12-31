import { use, useState, useCallback, useEffect, useLayoutEffect, useContext, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { ReactNode } from 'react';
import { UNSAFE_LocationContext } from 'react-router-dom';
import { isShown, RouteShownContext, RouteShownSignalContext } from '@/contexts/RouteShownContext';
import { RoutePathnameContext, RoutePathnameNowContext } from '@/contexts/RoutePathname';
import { PluginBoxContext } from '@/contexts/PluginBoxContext';
import { hasActiveModalOverlay, lockScroll, unlockScroll } from './useModalOverlay';
import { traceInteraction } from '@/utils/interaction-timer';
import { useHidesHighlights } from './useHidesHighlights';
import { keyTargetClaimsEscape } from './usePanelKeyRouter';
import { escapeWasConsumedByOthers } from '@/utils/escape-beep-guard';
import { fileCardOpenInFullscreen, selectionToolbarOpen } from '@/utils/file-card-escape';
import { log } from '@/utils/log';
import { usePhoneLayout } from './usePhoneLayout';
import { fullscreenArea, useFullscreenArea } from '@/components/layout/fullscreen-area';
import { readBoxesAhead } from '@/components/layout/boxes-ahead';
import {
  bindFullscreen, claimFullscreen, clearFullscreen, detachFullscreen, fullscreenHeldBy,
  keepsAcrossRoutes, newFullscreenId, releaseFullscreen, sheetPlace, subscribeFullscreen,
} from './fullscreen-owner';

/** Window event every live fullscreen sheet exits on. Fired by `yieldFullscreen`. */
export const FULLSCREEN_YIELD_EVENT = 'fullscreen:yield';

/**
 * Drop every fullscreen sheet because the user's action opened or revealed a
 * column on the home page (the COLUMN-OPEN EXIT documented on the hook below).
 * Call it FROM the code that opens the column (MainPage's openSessionOrToast /
 * openDraftColumn / handleLocateTaskById, which reveals the task panel's row), not from the button: the buttons are many (toast, letter,
 * task row, dock, chat session link, chat task link, the header's "Go to task",
 * fork chip, slash command) and the columns they open are few. `reason` lands in
 * the perf log as `interaction {name: fullscreen-yield, reason}`.
 *
 * `keep`: an element that must stay where it is (the panel a voice conversation runs in, for the
 * voice card's "Back to session"). The sheet that holds it stays full screen: dropping it closes
 * what the element stands in (a full-screen Board's card) and unmounts it. A sheet of this hook
 * does not know its own element, so with `keep` inside one of them none of them leaves, also one
 * that does not hold it (a sheet with a flag of its own can be full screen beside the one that
 * holds a place): that one is left to its own close. The other listeners of the event (the
 * Scratchpad) still give way.
 */
export function yieldFullscreen(reason: string, keep?: Element | null): void {
  const held = !!keep?.closest('.open-walnut-fullscreen');
  window.dispatchEvent(new CustomEvent(FULLSCREEN_YIELD_EVENT, { detail: { reason, held } }));
  // A place full screen with no sheet on screen (a page not open now) would come
  // back over the column this opens: the yield ends it too.
  if (!held) clearFullscreen();
}

/**
 * The place a tab sheet shows (fullscreen-owner.ts `sheetPlace`): `host` names
 * where it is hosted (a home column, the Ask slot, an Org node, a plugin), `item`
 * what it shows (the session). Full screen and the panel's own view are kept per
 * place, so the same session in two hosts keeps two views, and a host off the
 * home page keeps one per page.
 */
export function useSheetPlace(host: string, item: string): string {
  const inPluginBox = useContext(PluginBoxContext);
  const inHomePage = useContext(RouteShownSignalContext) !== null;
  const keeps = keepsAcrossRoutes(true, inHomePage, inPluginBox);
  // A home page panel's place is the same on every page, so it reads none: a move of the URL, or
  // Home going away and coming back, draws nothing in it.
  const page = useSheetPage(inHomePage, !keeps);
  return sheetPlace(host, item, keeps, page ?? '');
}

/** The page of a sheet under the hidden home page (useSheetPage). */
const AWAY_PAGE = '<away>';

/**
 * The page a sheet is on, read only when `wanted`: null otherwise, and then nothing of the route
 * is read at all, so the component draws for no move of it.
 *
 * Every chat panel calls these hooks, and they used to read the router's location and the home
 * page's shown flag on every render. The router's location is a new object on every move of the
 * URL (a page switch, an Org node picked, `navigate('/')` when a task link or a session opens on
 * Home), and React draws every reader of a context whose provider changed, past Home's held copy
 * (hooks/useStableNavigate.ts): each move ran the body of every open chat, the hidden home page's
 * included, and Home going away and coming back ran them again (2026-12-17).
 *
 * Under the hidden home page the page is `<away>` (the pathname is another page's by then: away
 * is a place of its own, so a sheet that does not keep across routes lets go of full screen there,
 * as on a page move). Otherwise it is the router's pathname (RoutePathnameContext: a string, so a
 * change of the search or the hash alone draws nothing), or the location itself where no provider
 * gives the pathname (a test's bare router).
 */
function useSheetPage(inHomePage: boolean, wanted: boolean): string | null {
  if (!wanted) return null;
  // `use`, not useContext: read only on this branch, so a sheet that does not ask is no reader.
  if (inHomePage && use(RouteShownContext) === false) return AWAY_PAGE;
  return use(RoutePathnameContext) ?? use(UNSAFE_LocationContext).location.pathname;
}

/**
 * CSS-promotion fullscreen hook — promotes an existing component to fullscreen
 * via CSS class toggle instead of creating a new component instance.
 *
 * Returns:
 * - isFullscreen: boolean state
 * - enterFullscreen / exitFullscreen: toggle methods
 * - fullscreenClass: CSS class string to apply to the target element
 * - FullscreenBackdrop: ReactPortal to render (backdrop overlay + ESC handler)
 *
 * ⚠️ ROUTE-CHANGE EXIT (do not remove — see below).
 * Every consumer of this hook lives inside MainPage, which App.tsx keeps MOUNTED
 * FOREVER and merely hides with a CSS class on navigation (to preserve chat/WS/
 * scroll state). So `isFullscreen` survives a route change — and the backdrop is
 * a PORTAL onto document.body, i.e. outside the hidden subtree. Result: navigating
 * away while fullscreen left a `position:fixed; z-index:9000; backdrop-filter:
 * blur(4px)` sheet over the whole next page, with no visible way to dismiss it
 * (the fullscreened panel it belonged to was hidden). Seen 2026-08-09: Open in
 * Notes left the whole Notes page blurred. Fixing it per-consumer would just
 * wait for the next consumer to forget, so the exit lives here.
 *
 * ⚠️ COLUMN-OPEN EXIT (same reasoning, same place). A pathname change is not the
 * only way the user leaves a fullscreen panel: on the home page, "Open session ↗"
 * on a permission toast (the toaster stacks ABOVE the sheet, so it is clickable
 * while fullscreen) and "Fork" in the panel's own chip row both open ANOTHER
 * column without touching the URL. The sheet stayed up and covered the column
 * the click had just opened, so the click seemed to do nothing (seen
 * 2026-09-15). MainPage's column-opening entry points now call `yieldFullscreen`,
 * and every live sheet drops. Two consequences are DECIDED, not accidental:
 *  - the panel whose OWN session was asked for drops too: "take me to the
 *    session" is answered by the plain column, never by a silent no-op under a
 *    Files view;
 *  - "Go to task" in the header and a task link in the chat drop it as well, even
 *    when the task's session is this very panel: what they reveal is the task in
 *    the todo list, which sits under the sheet exactly like a new column does.
 *  A background event never yields: quick-start / fork resolution, restore and
 *  `session:status-changed` write the columns directly, not through those two
 *  entry points, so a sheet only ever drops on the user's own gesture.
 */
export interface UseFullscreenOptions {
  /**
   * Full screen of the TAB (2026-10-27), so that moving between pages, such as
   * home and org, does not end it: the sheet stays full screen across a route
   * change and is there again on the way back. Only for an element the hidden
   * home page hides with it (a session panel): while its page is not on show
   * (RouteShownContext) the backdrop is not drawn, Esc is not taken and the body
   * is not locked, so the other page works as usual. A sheet entered while the
   * router is still catching up with a deep link from another page is simply
   * away for that beat, then on show. Everything else (the dock, which shows on
   * every page) keeps the ROUTE-CHANGE EXIT below, and so does a panel in a
   * plugin's box, which a move to another of the plugin's pages leaves.
   *
   * It also makes the sheet one of the tab's (fullscreen-owner.ts): full screen
   * is ONE state for every such sheet, one at a time, and leaving it anywhere
   * leaves it everywhere. A session panel passes it wherever it is hosted.
   */
  keepAcrossRoutes?: boolean;
  /**
   * The place the sheet shows (`useSheetPlace`). With it the tab's full screen
   * is kept on disk as that place: the sheet showing it after a remount (a
   * plugin reloaded, a page reload, a visit to another page, an app restart) is
   * full screen again until the user leaves it, and a move to another page by a
   * sheet that stays mounted is a move to another place.
   */
  place?: string;
  /** A phone layer replaces desktop chrome while its fullscreen place stays kept. */
  phoneLayer?: boolean;
  /**
   * Whether the consumer draws its sheet now (default true). A sheet that is drawn a render after
   * its full screen starts (a drawer that opens itself when a kept full screen comes back) says so,
   * so `--fullscreen-left` is written on it once it is there (fullscreen-area.ts writes the boxes
   * on screen).
   */
  drawn?: boolean;
}

export function useFullscreen(options: UseFullscreenOptions = {}) {
  const tab = options.keepAcrossRoutes === true;
  const inPluginBox = useContext(PluginBoxContext);
  // In the home page (its shown signal is one object for the page's life: reading it draws
  // nothing); outside it the sheet is always on show.
  const shownSignal = useContext(RouteShownSignalContext);
  const inHomePage = shownSignal !== null;
  // The router's pathname as last committed, read on a click (one object for the router's life).
  const pathNow = useContext(RoutePathnameNowContext);
  const keepAcrossRoutes = keepsAcrossRoutes(tab, inHomePage, inPluginBox);
  const [id] = useState(newFullscreenId);
  // The tab's sheets share the one owner (fullscreen-owner.ts); a nested or
  // page-wide sheet keeps its own flag.
  const [ownFlag, setOwnFlag] = useState(false);
  const place = tab ? options.place ?? null : null;
  const ownsTab = useSyncExternalStore(subscribeFullscreen, () => fullscreenHeldBy(id, place), () => false);
  const isFullscreen = tab ? ownsTab : ownFlag;
  // Off its page (the hidden home page, RouteShownContext) a full screen sheet that keeps across
  // routes is away. Only such a sheet reads the flag, and only while it is full screen: a sheet
  // that is not draws the same on either side, so Home going away draws nothing in it.
  const away = isFullscreen && keepAcrossRoutes && use(RouteShownContext) === false;
  // A sheet that leaves full screen on a route change reads its page, and only while full screen.
  const leavesOnRoute = !keepAcrossRoutes && place === null;
  const page = useSheetPage(inHomePage, isFullscreen && leavesOnRoute);
  // An away sheet is hidden (in Home by Home's own hide, elsewhere by visibility): its chat's marks must not paint on the page.
  useHidesHighlights(away);
  const phone = usePhoneLayout();
  const phoneSurface = options.phoneLayer === true && phone;
  const shownFullscreen = isFullscreen && !phoneSurface;
  const active = shownFullscreen && !away;
  // The sheet's rules read --fullscreen-left, written only while a sheet asks for it, on the sheet
  // and its backdrop once they are drawn; the backdrop comes back with the page (away), so that
  // writes it again.
  useFullscreenArea(shownFullscreen && options.drawn !== false, away, !away);
  const leave = useCallback(() => { if (tab) releaseFullscreen(id, place); else setOwnFlag(false); }, [tab, id, place]);
  // The page a sheet that leaves on a route change went full screen on (the effect below).
  const enteredOn = useRef<string | null>(null);

  // Timed: a click outside the sheet was seen to take about 3 seconds to exit,
  // with no log to point at. Both directions now land in the server log as
  // `[perf] interaction {name: fullscreen-enter|fullscreen-exit, ms}`, and a
  // main-thread block during the collapse is attributed to the phase.
  const enterFullscreen = useCallback(() => {
    traceInteraction('fullscreen-enter');
    // The page it is on now, as last committed: a move to another page made by the same click
    // lands in the same commit as full screen, and is a move away like any later one.
    if (leavesOnRoute && pathNow) enteredOn.current = inHomePage && !isShown(shownSignal) ? AWAY_PAGE : pathNow.current;
    // The boxes the sheet is placed from, read while the page is laid out: the commit reads none.
    fullscreenArea.settle();
    readBoxesAhead();
    if (tab) claimFullscreen(id, place); else setOwnFlag(true);
  }, [tab, id, place, leavesOnRoute, pathNow, inHomePage, shownSignal]);
  // Only the sheet that is full screen can leave it: a panel resetting itself
  // (a new session in it, a fresh mount) must never end another sheet's.
  const exitFullscreen = useCallback(() => {
    if (tab ? !fullscreenHeldBy(id, place) : !ownFlag) return;
    traceInteraction('fullscreen-exit');
    leave();
  }, [tab, id, place, ownFlag, leave]);

  // The sheet showing a place that is full screen holds it; going away, or on to
  // another place, it lets go and the place stays full screen for the next sheet
  // that shows it. A sheet with no place ends it when it goes away, so a sheet
  // mounted later never comes up full page.
  useLayoutEffect(() => {
    if (!tab) return;
    if (place === null) return () => releaseFullscreen(id);
    bindFullscreen(id, place);
    return () => detachFullscreen(id);
  }, [tab, id, place]);

  // Leaving the route drops fullscreen. Keyed on pathname only: a search-param
  // change (`/?s1=…`, the session columns' own deep-link state) is NOT a
  // navigation away and must not collapse a panel the user just expanded. A
  // sheet with a place has the page in it: there the move is a move to another place.
  // Under the hidden home page leaving Home is the page `<away>` (useSheetPage).
  // The page is read only while the sheet is full screen (nothing to drop otherwise): the one it
  // went full screen on is kept (enterFullscreen notes it; where no provider gives the pathname
  // with no render, the first page read stands for it), and one that differs is the move.
  useEffect(() => {
    if (page === null) { enteredOn.current = null; return; }
    if (enteredOn.current === null) { enteredOn.current = page; return; }
    if (enteredOn.current === page) return;
    enteredOn.current = null;
    leave();
  }, [page, leave]);

  // ESC key handler + ref-counted body scroll lock (shares count with
  // useModalOverlay), and the column-open yield below. All subscribed only WHILE
  // fullscreen, so a page with twenty idle panels pays nothing per yield.
  useEffect(() => {
    if (!active) return;
    lockScroll();
    const handleKeyDown = (e: KeyboardEvent) => {
      // A consumer that used the Esc (palette, picker, confirm) prevented it, and a
      // question page or open drawer in the target panel claims it first: one Esc
      // closes one layer, fullscreen exits only at the root with nothing open.
      if (e.key !== 'Escape') return;
      // Esc sometimes did not leave fullscreen, and no log showed why:
      // name the layer that kept it.
      const kept = hasActiveModalOverlay() ? 'modal-overlay'
        : escapeWasConsumedByOthers(e) ? 'consumed-by-other-handler'
        : keyTargetClaimsEscape() ? 'panel-layer-open'
        : selectionToolbarOpen(document) ? 'selection-toolbar-open'
        : fileCardOpenInFullscreen(document) ? 'file-card-open'
        : null;
      if (kept) {
        log.info('fullscreen', 'escape kept fullscreen open', { reason: kept, target: (e.target as HTMLElement | null)?.tagName });
        return;
      }
      e.stopPropagation();
      leave();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      unlockScroll();
    };
  }, [active, leave]);

  // The column-open yield also holds while the sheet is away: a session opened
  // from another page lands in a home column, which a sheet coming back full
  // screen would cover. Its own interaction name, not `fullscreen-exit`: the
  // frame after a yield also mounts the column that caused it, so timing it as
  // an exit would inflate the collapse baseline this file's tracing exists to watch.
  useEffect(() => {
    if (!isFullscreen) return;
    const handleYield = (e: Event) => {
      const detail = (e as CustomEvent<{ reason?: string; held?: boolean }>).detail;
      // The sheet holds what the caller must keep on screen (yieldFullscreen `keep`): it stays.
      if (detail?.held) return;
      const reason = detail?.reason ?? 'unknown';
      traceInteraction('fullscreen-yield', { reason });
      leave();
    };
    window.addEventListener(FULLSCREEN_YIELD_EVENT, handleYield);
    return () => window.removeEventListener(FULLSCREEN_YIELD_EVENT, handleYield);
  }, [isFullscreen, leave]);

  // Backdrop portal — rendered by the consumer in their JSX. Inside a plugin App's box the sheet
  // stacks inside the box (plugin-bounds.css isolates and clips it), so a backdrop on the body would
  // lie over it and every click would only leave full screen: there the backdrop renders where the
  // consumer puts it, beside the sheet, and both cover the box alone.
  const backdrop = active ? (
    <div
      className="open-walnut-fullscreen-backdrop"
      onClick={exitFullscreen}
      aria-hidden="true"
    />
  ) : null;
  const FullscreenBackdrop: ReactNode = backdrop && !inPluginBox ? createPortal(backdrop, document.body) : backdrop;

  // Away, the sheet is hidden outright: in hidden Home by Home's own hide, whose
  // transform also holds a position:fixed sheet (utils/home-away.ts), elsewhere
  // by fullscreen-tab.css.
  const fullscreenClass = shownFullscreen ? (away ? ' open-walnut-fullscreen open-walnut-fullscreen-away' : ' open-walnut-fullscreen') : '';

  // Shown full screen on this page, in the page itself: not hidden away on another page, and not
  // inside a plugin's box, whose own rule keeps the sheet within the box (plugin-bounds.css).
  const fullscreenInPage = shownFullscreen && !away && !inPluginBox;

  return { isFullscreen, shownFullscreen, fullscreenInPage, enterFullscreen, exitFullscreen, fullscreenClass, FullscreenBackdrop };
}
