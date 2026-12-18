import { useContext, useState, type ReactNode } from 'react';
import { UNSAFE_LocationContext } from 'react-router-dom';
import { RouteShownContext } from './RouteShownContext';
import { RoutePathnameContext } from './RoutePathname';

type LocationValue = React.ContextType<typeof UNSAFE_LocationContext>;

const sameAddress = (a: LocationValue, b: LocationValue): boolean =>
  a.location.pathname === b.location.pathname && a.location.search === b.location.search && a.location.hash === b.location.hash;

/** What Home's subtree reads (`value`), the live location it stands for (`covers`), and whether
 *  Home was on show at the last render. */
interface Held { value: LocationValue; covers: LocationValue; shown: boolean }

/**
 * The home page's router location, held while the page is away (App.tsx keeps Home mounted
 * behind every other route, `RouteShownContext` false).
 *
 * BrowserRouter is not a data router, so every `useNavigate()` and `useLocation()` draws again on
 * every move of the URL. Under Home that is the task list, every open chat panel and the links of
 * its messages, all drawn again behind a page that does not show them, and again on the way back,
 * and on every `?node=` pick on /org (2026-12-09, the user: Home to Org "takes like 5s, typing is
 * also slow"; at 4x throttle the switch held one 800 ms task, and hidden Home drew its 54 rows and
 * both panels in it).
 *
 * Off Home the subtree keeps the location it last showed. Back on Home at the same address it keeps
 * that very object, so nothing under Home draws for the trip; any other move, and every move while
 * Home is on show (a new state or key included), reaches it as the router gives it. The pathname
 * alone (RoutePathnameContext) is held with it, so a reader under Home never reads another page's.
 *
 * While away, the router's own `useNavigate` and `useHref` under Home resolve a relative path
 * against the held address. `useStableNavigate` (hooks/useStableNavigate.ts) reads no location:
 * it resolves a path against the address in the bar, so it is for absolute paths, and a path that
 * may be relative goes through `useRouteNavigate` (read as the router's own, from where it is called).
 * A part of Home that must know it is away reads `RouteShownContext`, never the pathname
 * (useFullscreen, HomeCompanionPanel; tests/web/route-location-readers-ratchet.test.ts lists
 * every reader). Guards: tests/web/held-route-location.test.ts,
 * tests/e2e/browser/org-home-redraw-budget.spec.ts.
 */
export function HeldRouteLocation({ children }: { children: ReactNode }) {
  const live = useContext(UNSAFE_LocationContext);
  const shown = useContext(RouteShownContext) !== false;
  const [held, setHeld] = useState<Held>(() => ({ value: live, covers: live, shown }));
  let next = held;
  if (!shown) next = held.shown ? { ...held, shown: false } : held;
  else if (live === held.covers) next = held.shown ? held : { ...held, shown: true };
  else if (!held.shown && sameAddress(held.value, live)) next = { value: held.value, covers: live, shown: true };
  else next = { value: live, covers: live, shown: true };
  // A state update while rendering, as React allows: it settles in one more pass.
  if (next !== held) setHeld(next);
  return (
    <UNSAFE_LocationContext.Provider value={next.value}>
      <RoutePathnameContext.Provider value={next.value.location.pathname}>{children}</RoutePathnameContext.Provider>
    </UNSAFE_LocationContext.Provider>
  );
}
