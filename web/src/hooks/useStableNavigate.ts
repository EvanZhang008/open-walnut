/**
 * `useNavigate()` that reads no router location: it goes through the router's navigator
 * (NavigationContext, one value for the app's life), so the component that calls it never draws
 * for a move of the URL.
 *
 * React 19 schedules every reader of a context whose provider changed above it, even past a nearer
 * provider of the same context that kept its value (react-dom's propagateContextChanges has no
 * check for one). Home re-provides the router location while it is away (HeldRouteLocation.tsx),
 * yet every useNavigate() under it, which reads the location, ran its component again on every move
 * of the URL: the chat history (761 hooks) and each of its message rows, in every open chat, on
 * every switch to and from Home (2026-12-11; tests/web/route-location-readers-ratchet.test.ts).
 *
 * A path is resolved against the address in the bar when the call is made, not the route the
 * caller sits in: every caller passes an absolute path, for which the two are the same. A path
 * that may be relative (one a plugin or the server hands over) goes through
 * hooks/useRouteNavigate.tsx, which resolves it as the router's own navigate does.
 */
import { useContext, useLayoutEffect, useMemo, useRef } from 'react';
import { UNSAFE_NavigationContext, resolvePath, type NavigateFunction, type NavigateOptions, type To } from 'react-router-dom';

export function useStableNavigate(): NavigateFunction {
  const { basename, navigator } = useContext(UNSAFE_NavigationContext);
  // As the router's own: a navigate called while the caller first renders does nothing.
  const active = useRef(false);
  useLayoutEffect(() => { active.current = true; }, []);
  return useMemo(() => {
    const navigate = (to: To | number, options: NavigateOptions = {}): void => {
      if (!active.current) return;
      if (typeof to === 'number') { navigator.go(to); return; }
      const path = resolvePath(to, globalThis.location?.pathname ?? '/');
      if (basename !== '/') path.pathname = path.pathname === '/' ? basename : `${basename.replace(/\/+$/, '')}/${path.pathname.replace(/^\/+/, '')}`;
      (options.replace ? navigator.replace : navigator.push)(path, options.state, options);
    };
    return navigate as NavigateFunction;
  }, [basename, navigator]);
}
