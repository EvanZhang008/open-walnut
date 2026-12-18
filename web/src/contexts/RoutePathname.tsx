import { createContext, useLayoutEffect, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';

/**
 * The router's pathname alone, as a string: null where no router gives it.
 *
 * `useLocation()` hands a new object on every move of the URL, a change of the search or the hash
 * included, and React draws every reader of it. A component that needs to know which PAGE it is on
 * reads this instead and draws for a move to another page only: an Org node picked (`?node=`), or
 * a session opened on Home (`navigate('/')` on Home), draws nothing in it (2026-12-17: each of
 * those ran the body of every open chat panel, hooks/useFullscreen.tsx).
 *
 * A reader still draws for every move to another page, the hidden home page's readers included:
 * Home gives its own held pathname below (HeldRouteLocation.tsx), yet React draws a reader for a
 * change of any provider above it. So a part that sits in every chat panel, or anywhere under
 * Home, reads it on a branch only (`use`), while it has something to do with its page: a sheet
 * reads it while it is full screen. tests/web/route-location-readers-ratchet.test.ts lists every
 * reader; one more fails it.
 */
export const RoutePathnameContext = createContext<string | null>(null);

/**
 * The same pathname as last committed, read with no render: one object for the router's life, so
 * reading the context draws nothing. For code that runs on a click (a sheet going full screen
 * notes the page it was on, hooks/useFullscreen.tsx). Null where no router gives it.
 *
 * It is the router's own everywhere, under the home page too: Home holds the pathname it shows
 * (above), not this, so a reader under Home that wants Home's page asks first whether Home is on
 * show (useFullscreen's enterFullscreen). And it is written in a layout effect of the part right
 * under the router, after those of everything below it: a layout effect below that reads it in
 * the commit of a move still reads the page before. Read it from a click or a later task.
 */
export const RoutePathnameNowContext = createContext<{ readonly current: string } | null>(null);

/**
 * Gives the pathname of the router it sits in. Every router of the app wraps what it shows in one
 * (main.tsx, popout/AppOwnRouter.tsx), so a reader under an app's own router reads that router's
 * page, never the window's. tests/web/route-pathname.test.ts fails on a router without it.
 */
export function RoutePathname({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const [now] = useState(() => ({ current: pathname }));
  useLayoutEffect(() => { now.current = pathname; }, [now, pathname]);
  return (
    <RoutePathnameNowContext.Provider value={now}>
      <RoutePathnameContext.Provider value={pathname}>{children}</RoutePathnameContext.Provider>
    </RoutePathnameNowContext.Provider>
  );
}
