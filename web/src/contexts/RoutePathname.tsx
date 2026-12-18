import { createContext, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';

/**
 * The router's pathname alone, as a string: null where no router gives it.
 *
 * `useLocation()` hands a new object on every move of the URL, a change of the search or the hash
 * included, and React draws every reader of it. A component that only needs to know which PAGE it
 * is on reads this instead and draws for a move to another page only: an Org node picked
 * (`?node=`), or a session opened on Home (`navigate('/')` on Home), draws nothing in it
 * (2026-12-17: each of those ran the body of every open chat panel, hooks/useFullscreen.tsx).
 */
export const RoutePathnameContext = createContext<string | null>(null);

/**
 * Gives the pathname of the router it sits in. Every router of the app wraps what it shows in one
 * (main.tsx, popout/AppOwnRouter.tsx), so a reader under an app's own router reads that router's
 * page, never the window's. tests/web/route-pathname.test.ts fails on a router without it.
 */
export function RoutePathname({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return <RoutePathnameContext.Provider value={pathname}>{children}</RoutePathnameContext.Provider>;
}
